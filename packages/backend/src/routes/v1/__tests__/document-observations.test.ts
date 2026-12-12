import { readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTableConfig } from 'drizzle-orm/pg-core';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { documentObservations } from '../../../db/schema/index.js';
import type { ClarityResourcePrincipal } from '../../../middleware/resource-auth.js';
import {
  type DocumentObservationStore,
  type ObservationCaller,
  type ObservationInput,
  type PublicObservation,
  observationKey,
} from '../../../search/document-observations.js';
import { documentObservationsRouter } from '../document-observations.js';

/**
 * `/v1/documents/observations` over real HTTP, with the store replaced by one
 * that records what the route handed it. Idempotency, caller isolation and the
 * crawled-document invariant against PostgreSQL are in
 * `document-observations.postgres.test.ts`; the invariant's structural half is
 * at the bottom of this file.
 */

let principal: ClarityResourcePrincipal;
const calls: { method: string; caller: ObservationCaller; value: unknown }[] = [];
const rows = new Map<string, PublicObservation & { caller: ObservationCaller }>();
let created = true;

const sameCaller = (a: ObservationCaller, b: ObservationCaller) =>
  a.ownerAccountId === b.ownerAccountId && a.applicationId === b.applicationId;

const store: DocumentObservationStore = {
  async observe(caller, input: ObservationInput) {
    calls.push({ method: 'observe', caller, value: input });
    const id = `obs-${rows.size + 1}`;
    rows.set(id, {
      id,
      caller,
      url: input.url,
      title: input.title,
      description: input.description,
      sourceImageUrl: input.imageUrl,
      source: input.source,
      subject: input.subject,
      observedAt: '2026-12-12T00:00:00.000Z',
    });
    return { id, created };
  },
  async get(caller, ids) {
    calls.push({ method: 'get', caller, value: ids });
    return ids.flatMap((id) => {
      const row = rows.get(id);
      if (!row || !sameCaller(row.caller, caller)) return [];
      const { caller: _caller, ...observation } = row;
      return [observation];
    });
  },
  async delete(caller, id) {
    calls.push({ method: 'delete', caller, value: id });
    const row = rows.get(id);
    if (!row || !sameCaller(row.caller, caller)) return false;
    return rows.delete(id);
  },
};

const service = (
  authority: 'first_party' | 'external',
  scopes: string[] = [],
): ClarityResourcePrincipal =>
  authority === 'first_party'
    ? {
        active: true,
        permissions: [],
        kind: 'service',
        accountId: 'mention-owner',
        applicationId: 'mention',
        credentialId: 'credential-1',
        authority,
        environment: 'development',
        audience: 'oxy-api',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }
    : {
        active: true,
        permissions: [],
        kind: 'service',
        accountId: 'external-owner',
        applicationId: 'external-app',
        credentialId: 'credential-2',
        authority,
        environment: 'development',
        audience: 'oxy-api',
        expiresAt: '2099-01-01T00:00:00.000Z',
        scopes,
      };

let server: Server;
let origin: string;

const call = (method: string, path: string, body?: unknown) =>
  fetch(`${origin}/documents/observations${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const card = {
  url: 'https://news.example/story',
  title: 'A story',
  description: 'What the remote server said about it.',
  imageUrl: 'https://cdn.remote.example/card.jpg',
  source: 'activitypub',
  subject: 'https://remote.example/users/a/statuses/1',
};

describe('/v1/documents/observations', () => {
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.resourcePrincipal = principal;
      next();
    });
    app.use('/documents/observations', documentObservationsRouter(store));
    server = app.listen(0);
    await new Promise((done) => server.once('listening', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    principal = service('first_party');
    calls.length = 0;
    rows.clear();
    created = true;
  });
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  it('stores a card as the calling application and answers its id', async () => {
    const response = await call('POST', '', card);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 'obs-1' });
    expect(calls).toEqual([
      {
        method: 'observe',
        caller: { ownerAccountId: 'mention-owner', applicationId: 'mention' },
        value: card,
      },
    ]);
  });

  it('answers 200 with the same id when the observation already existed', async () => {
    created = false;
    const response = await call('POST', '', card);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'obs-1' });
  });

  it('accepts a card with only a description, and trims its text', async () => {
    const response = await call('POST', '', {
      url: 'https://news.example/b',
      description: '  Only a description  ',
      title: '   ',
      source: 'atproto',
      subject: 'at://did:plc:abc/app.bsky.feed.post/3k',
    });
    expect(response.status).toBe(201);
    expect(calls[0].value).toEqual({
      url: 'https://news.example/b',
      description: 'Only a description',
      source: 'atproto',
      subject: 'at://did:plc:abc/app.bsky.feed.post/3k',
    });
  });

  it.each([
    ['no title or description', { ...card, title: undefined, description: ' ' }],
    ['a non-HTTP URL', { ...card, url: 'ftp://news.example/story' }],
    ['a URL with credentials', { ...card, url: 'https://user:pw@news.example/' }],
    ['a URL that is not one', { ...card, url: 'not a url' }],
    ['an overlong URL', { ...card, url: `https://news.example/${'a'.repeat(2100)}` }],
    ['a non-HTTP image', { ...card, imageUrl: 'javascript:alert(1)' }],
    ['an overlong title', { ...card, title: 'a'.repeat(301) }],
    ['an overlong description', { ...card, description: 'a'.repeat(1001) }],
    ['an unknown source', { ...card, source: 'rss' }],
    ['no subject', { ...card, subject: '' }],
    ['an overlong subject', { ...card, subject: `https://r.example/${'a'.repeat(2100)}` }],
  ])('refuses %s', async (_label, body) => {
    const response = await call('POST', '', body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } });
    expect(calls).toEqual([]);
  });

  it('reads one by id, and only the caller’s own', async () => {
    await call('POST', '', card);
    const own = await call('GET', '/obs-1');
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({
      id: 'obs-1',
      url: card.url,
      title: card.title,
      description: card.description,
      sourceImageUrl: card.imageUrl,
      source: 'activitypub',
      subject: card.subject,
      observedAt: '2026-12-12T00:00:00.000Z',
    });
    principal = service('external', ['clarity:index']);
    const other = await call('GET', '/obs-1');
    expect(other.status).toBe(404);
    expect(await other.json()).toMatchObject({ error: { code: 'observation_not_found' } });
  });

  it('reads a batch of up to 50 ids', async () => {
    await call('POST', '', card);
    const response = await call('POST', '/batch', { ids: ['missing', 'obs-1'] });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { id: string }[] };
    expect(body.data.map((row) => row.id)).toEqual(['obs-1']);
    const ids = Array.from({ length: 51 }, (_, index) => `obs-${index}`);
    expect((await call('POST', '/batch', { ids })).status).toBe(400);
    expect((await call('POST', '/batch', { ids: [] })).status).toBe(400);
  });

  it('deletes with 204 whether or not it was there, and never another caller’s', async () => {
    await call('POST', '', card);
    principal = service('external', ['clarity:index']);
    expect((await call('DELETE', '/obs-1')).status).toBe(204);
    expect(rows.has('obs-1')).toBe(true);
    principal = service('first_party');
    expect((await call('DELETE', '/obs-1')).status).toBe(204);
    expect(rows.has('obs-1')).toBe(false);
    expect((await call('DELETE', '/obs-1')).status).toBe(204);
  });

  it('needs clarity:index from an external caller; a first-party app needs no scope', async () => {
    principal = service('external', ['clarity:search']);
    for (const [method, path, body] of [
      ['POST', '', card],
      ['POST', '/batch', { ids: ['obs-1'] }],
      ['GET', '/obs-1', undefined],
      ['DELETE', '/obs-1', undefined],
    ] as const) {
      const response = await call(method, path, body);
      expect(response.status).toBe(403);
    }
    expect(calls).toEqual([]);
  });
});

describe('the observation table', () => {
  it('is unique per owner, application and (subject, canonical URL) digest', () => {
    const config = getTableConfig(documentObservations);
    expect(
      config.uniqueConstraints.map((item) => item.columns.map((column) => column.name)),
    ).toEqual([['owner_account_id', 'application_id', 'observation_key']]);
    expect(observationKey('s', 'https://a.example/')).toMatch(/^[a-f0-9]{64}$/);
    expect(observationKey('s', 'https://a.example/')).not.toBe(
      observationKey('t', 'https://a.example/'),
    );
  });
});

/**
 * THE INVARIANT, structurally: a post's card never becomes Clarity's card for
 * its URL. Only the observation module touches the observation table, it
 * touches no crawled-document table, and only its route imports it, so no
 * crawl, resolve, search or image path can read an observation.
 */
describe('observations never feed crawled documents', () => {
  const src = fileURLToPath(new URL('../../../', import.meta.url));
  const sources = (readdirSync(src, { recursive: true }) as string[])
    .filter(
      (file) => file.endsWith('.ts') && !file.includes('__tests__') && !file.endsWith('.test.ts'),
    )
    .map((file) => ({
      file: relative(src, join(src, file)),
      // Code only: the docs around it name the tables they keep apart.
      text: readFileSync(join(src, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, ''),
    }));

  it('lets only the observation module touch the observation table', () => {
    const touching = sources
      .filter(({ text }) => /\bdocumentObservations\b|clarity_document_observations/.test(text))
      .map(({ file }) => file)
      .sort();
    expect(touching).toEqual(['db/schema/index.ts', 'search/document-observations.ts']);
  });

  it('keeps the observation module off every crawled-document table', () => {
    const module = sources.find(({ file }) => file === 'search/document-observations.ts');
    expect(module?.text).toBeDefined();
    expect(module?.text).not.toMatch(
      /\b(searchDocuments|searchDocumentUrls|searchChunks|crawlJobs|crawlPages|imageCache|imageReferences)\b|clarity_search_|clarity_crawl_|clarity_image_/,
    );
  });

  it('is imported by its route alone', () => {
    const importers = sources
      .filter(({ text }) => /document-observations\.js['"]/.test(text))
      .map(({ file }) => file)
      .sort();
    expect(importers).toEqual([
      'routes/v1/document-observations.ts',
      'routes/v1/search-platform.ts',
    ]);
    const platform = sources.find(({ file }) => file === 'routes/v1/search-platform.ts');
    expect(platform?.text).not.toMatch(/search\/document-observations\.js/);
  });
});
