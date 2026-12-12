import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq, inArray } from 'drizzle-orm';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../../db/index.js';
import {
  documentObservations,
  searchDocuments,
  searchDocumentUrls,
} from '../../../db/schema/index.js';
import type { ClarityResourcePrincipal } from '../../../middleware/resource-auth.js';

let principal: Extract<ClarityResourcePrincipal, { kind: 'service' }>;
vi.mock('../../../middleware/resource-auth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../middleware/resource-auth.js')>()),
  authenticateResource: (req: Request, _res: Response, next: NextFunction) => {
    req.resourcePrincipal = principal;
    next();
  },
  requireResourceRequestRate: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
const { default: router, fetchedDocuments } = await import('../search-platform.js');
const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
if (databaseUrl && new URL(databaseUrl).pathname !== '/clarity_ci')
  throw new Error('Use only clarity_ci');
const suite = databaseUrl ? describe : describe.skip;

/**
 * `/v1/documents/observations` against PostgreSQL through the real search
 * platform router: idempotency, caller isolation, deletion, and the invariant
 * that a post's card never becomes (or changes) Clarity's document for its URL.
 */
const owner = `observations-test-${crypto.randomUUID()}`;
const unseenUrl = `https://observations-test.example/unseen-${crypto.randomUUID()}`;
const crawledUrl = `https://observations-test.example/crawled-${crypto.randomUUID()}`;
const crawledId = crypto.randomUUID();
const subject = 'https://remote.example/users/a/statuses/1';
let server: Server;
let origin: string;

const call = (method: string, path: string, body?: unknown) =>
  fetch(`${origin}/documents/observations${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const observe = async (body: Record<string, unknown>) => {
  const response = await call('POST', '', {
    source: 'activitypub',
    subject,
    title: 'What the remote server says',
    ...body,
  });
  return { status: response.status, id: ((await response.json()) as { id: string }).id };
};
const ownRows = () =>
  getDb().select().from(documentObservations).where(eq(documentObservations.ownerAccountId, owner));

suite('document observations on PostgreSQL', () => {
  beforeAll(async () => {
    connectPostgres(databaseUrl);
    const app = express();
    app.use(express.json());
    app.use(router);
    server = app.listen(0);
    await new Promise((done) => server.once('listening', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    principal = {
      active: true,
      permissions: [],
      kind: 'service',
      accountId: owner,
      applicationId: 'mention',
      credentialId: 'credential-a',
      authority: 'first_party',
      environment: 'development',
      audience: 'oxy-api',
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
    await getDb()
      .delete(documentObservations)
      .where(eq(documentObservations.ownerAccountId, owner));
    await getDb()
      .delete(searchDocuments)
      .where(inArray(searchDocuments.canonicalUrl, [unseenUrl, crawledUrl]));
  });
  afterAll(async () => {
    await getDb()
      .delete(documentObservations)
      .where(eq(documentObservations.ownerAccountId, owner));
    await getDb()
      .delete(searchDocuments)
      .where(inArray(searchDocuments.canonicalUrl, [unseenUrl, crawledUrl]));
    await new Promise<void>((done) => server.close(() => done()));
    await closePostgres();
  });

  it('is idempotent per caller, subject and canonical URL, keeping the latest card', async () => {
    const first = await observe({ url: unseenUrl, title: 'First' });
    expect(first.status).toBe(201);
    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // The same link spelled with a fragment and an upper-case host is the same URL.
    const spelled = unseenUrl.replace('observations-test.example', 'OBSERVATIONS-TEST.example');
    const retried = await observe({ url: `${spelled}#card`, title: 'Edited' });
    expect(retried).toEqual({ status: 200, id: first.id });
    const rows = await ownRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Edited', url: `${spelled}#card` });

    const otherPost = await observe({ url: unseenUrl, subject: `${subject}/other` });
    expect(otherPost.status).toBe(201);
    expect(otherPost.id).not.toBe(first.id);
    expect(await ownRows()).toHaveLength(2);
  });

  it('reads by id and in batches, only for the caller that wrote it', async () => {
    const a = await observe({
      url: unseenUrl,
      description: 'A description',
      imageUrl: 'https://cdn.remote.example/a.jpg',
    });
    const b = await observe({ url: crawledUrl, subject: `${subject}/b` });
    const one = await call('GET', `/${a.id}`);
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({
      id: a.id,
      url: unseenUrl,
      title: 'What the remote server says',
      description: 'A description',
      sourceImageUrl: 'https://cdn.remote.example/a.jpg',
      source: 'activitypub',
      subject,
    });
    const batch = await call('POST', '/batch', { ids: [b.id, 'unknown', a.id, b.id] });
    expect(((await batch.json()) as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([
      b.id,
      a.id,
    ]);

    principal = { ...principal, applicationId: 'another-app' };
    expect((await call('GET', `/${a.id}`)).status).toBe(404);
    expect(
      ((await (await call('POST', '/batch', { ids: [a.id] })).json()) as { data: unknown[] }).data,
    ).toEqual([]);
    expect((await call('DELETE', `/${a.id}`)).status).toBe(204);
    expect(await ownRows()).toHaveLength(2);
  });

  it('deletes, and a repeated delete still succeeds', async () => {
    const { id } = await observe({ url: unseenUrl });
    expect((await call('DELETE', `/${id}`)).status).toBe(204);
    expect(await ownRows()).toHaveLength(0);
    expect((await call('GET', `/${id}`)).status).toBe(404);
    expect((await call('DELETE', `/${id}`)).status).toBe(204);
  });

  it('never creates, changes or stands in for the crawled document of its URL', async () => {
    await getDb().insert(searchDocuments).values({
      id: crawledId,
      requestedUrl: crawledUrl,
      canonicalUrl: crawledUrl,
      status: 'indexed',
      title: 'What the page says',
      description: 'Clarity read this from the page.',
      imageUrl: 'https://observations-test.example/real.jpg',
    });
    const [before] = await getDb()
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.id, crawledId));

    await observe({
      url: crawledUrl,
      title: 'Poisoned title',
      description: 'Poisoned description',
      imageUrl: 'https://evil.example/poison.jpg',
    });
    await observe({ url: unseenUrl, title: 'Poisoned title' });

    const [after] = await getDb()
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.id, crawledId));
    expect(after).toEqual(before);
    expect(
      await getDb()
        .select({ id: searchDocuments.id })
        .from(searchDocuments)
        .where(eq(searchDocuments.canonicalUrl, unseenUrl)),
    ).toEqual([]);
    expect(
      await getDb()
        .select({ url: searchDocumentUrls.url })
        .from(searchDocumentUrls)
        .where(and(inArray(searchDocumentUrls.url, [unseenUrl, crawledUrl]))),
    ).toEqual([]);

    const resolved = await fetchedDocuments([crawledUrl, unseenUrl]);
    expect(resolved.get(crawledUrl)?.title).toBe('What the page says');
    expect(resolved.has(unseenUrl)).toBe(false);
    const byUrl = await fetch(`${origin}/documents/by-url?url=${encodeURIComponent(unseenUrl)}`);
    expect(byUrl.status).toBe(404);
  });
});
