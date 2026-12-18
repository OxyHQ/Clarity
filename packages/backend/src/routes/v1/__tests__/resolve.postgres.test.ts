import type { ResolveResult } from '@clarity.surf/sdk';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePostgres, connectPostgres, getDb } from '../../../db/index.js';
import { imageKey } from '../../../search/image-cache.js';
import {
  crawlJobs,
  crawlPages,
  searchDocuments,
  searchChunks,
  imageCache,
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
const { default: router } = await import('../search-platform.js');
const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
if (databaseUrl && new URL(databaseUrl).pathname !== '/clarity_ci')
  throw new Error('Use only clarity_ci');
const suite = databaseUrl ? describe : describe.skip;
const owner = `resolve-test-${crypto.randomUUID()}`;
const urls = [
  'https://resolve-test.example/a',
  'https://resolve-test.example/b',
  'https://resolve-test.example/c',
];
let server: Server;
let origin: string;
const bodyOf = (response: globalThis.Response) =>
  response.json() as Promise<{ data: ResolveResult[] }>;
const resolve = (
  requested: string[],
  waitMs = 0,
  key?: string,
  includeContent?: boolean,
  visible?: boolean,
) =>
  fetch(`${origin}/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify({ urls: requested, waitMs, includeContent, visible }),
  });

suite('resolve queue ownership on PostgreSQL and HTTP', () => {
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
      applicationId: 'app-a',
      credentialId: 'credential-a',
      authority: 'external',
      environment: 'development',
      audience: 'oxy-api',
      expiresAt: '2099-01-01T00:00:00.000Z',
      scopes: ['clarity:index'],
    };
    await getDb().delete(crawlJobs).where(eq(crawlJobs.ownerAccountId, owner));
    await getDb().delete(searchDocuments).where(eq(searchDocuments.canonicalUrl, urls[0]));
  });
  afterAll(async () => {
    await getDb().delete(crawlJobs).where(eq(crawlJobs.ownerAccountId, owner));
    await getDb().delete(searchDocuments).where(eq(searchDocuments.canonicalUrl, urls[0]));
    await new Promise<void>((done) => server.close(() => done()));
    await closePostgres();
  });
  it('serves cards without the article body while preserving default reads and duplicate URLs', async () => {
    const card = { title: 'Winter soup', description: 'A simple recipe' };
    const mainContent = 'A long article. '.repeat(3000);
    await getDb()
      .insert(searchDocuments)
      .values({
        id: crypto.randomUUID(),
        canonicalUrl: urls[0],
        requestedUrl: urls[0],
        status: 'indexed',
        ...card,
        mainContent,
      });
    const full = await bodyOf(await resolve([urls[0]]));
    expect(full.data[0].document).toMatchObject({ ...card, content: mainContent });
    const result = await bodyOf(await resolve([urls[0], urls[0], urls[1]], 1, undefined, false));
    expect(result.data).toHaveLength(3);
    expect(result.data[0].document).toMatchObject(card);
    expect(result.data[0].document).not.toHaveProperty('content');
    expect(result.data[1]).toEqual(result.data[0]);
    expect(result.data[2].status).toBe('queued');
  });
  it('recovers a bounded compact description from an indexed article or its first chunk only', async () => {
    const id = crypto.randomUUID();
    const fetchedAt = new Date();
    const title = 'Les estrelles';
    const intro =
      'La pluja de meteors començarà aquest cap de setmana i serà visible des de tot el país.';
    const text = title + ' — ' + intro + ' Detalls.'.repeat(180);
    await getDb().insert(searchDocuments).values({
      id,
      canonicalUrl: urls[0],
      requestedUrl: urls[0],
      status: 'indexed',
      documentType: 'news',
      title,
      fetchedAt,
      mainContent: text,
    });
    const card = async () =>
      (await bodyOf(await resolve([urls[0]], 0, undefined, false))).data[0].document;
    const first = await card();
    expect(first).toMatchObject({
      description: expect.stringMatching(/^La pluja.*…$/u),
      evidence: {
        description: {
          source: 'readability',
          selector: 'excerpt',
          extractedAt: fetchedAt.toISOString(),
        },
      },
    });
    expect(first).not.toHaveProperty('content');
    expect(first).not.toHaveProperty('previewText');
    expect((await bodyOf(await resolve([urls[0]]))).data[0].document).not.toHaveProperty(
      'description',
    );
    const change = (values: Partial<typeof searchDocuments.$inferInsert>) =>
      getDb().update(searchDocuments).set(values).where(eq(searchDocuments.id, id));
    await change({ mainContent: null });
    await getDb().insert(searchChunks).values({
      id: crypto.randomUUID(),
      documentId: id,
      position: 0,
      startOffset: 0,
      endOffset: text.length,
      text,
      extractorVersion: 'test',
    });
    expect(await card()).toEqual(first);
    await change({ noindex: true });
    expect(await card()).not.toHaveProperty('description');
    await change({ noindex: false, status: 'blocked' });
    expect(await card()).not.toHaveProperty('description');
    await change({
      status: 'indexed',
      mainContent: 'We use cookies to improve your experience. ' + intro,
    });
    expect(await card()).not.toHaveProperty('description');
  });
  it('uses a leading sentence for public pages without leaking navigation, tracking links or page text', async () => {
    const id = crypto.randomUUID();
    const intro =
      'Les noves línies de transport metropolità arribaran al centre de la ciutat aquest cap de setmana.';
    const title = '![Transport](https://example.org/tracker.png)';
    await getDb()
      .insert(searchDocuments)
      .values({
        id,
        canonicalUrl: urls[0],
        requestedUrl: urls[0],
        status: 'indexed',
        documentType: 'page',
        title,
        fetchedAt: new Date(),
        mainContent: 'Transport — ' + intro + ' More content.',
      });
    const card = async () =>
      (await bodyOf(await resolve([urls[0]], 0, undefined, false))).data[0].document;
    const compact = await card();
    expect(compact).toMatchObject({ title: 'Transport', description: intro });
    expect(compact).not.toHaveProperty('content');
    expect(compact).not.toHaveProperty('previewText');
    expect((await bodyOf(await resolve([urls[0]]))).data[0].document?.title).toBe(title);
    for (const text of [
      'Skip to content. ' + intro,
      'Menu | Contact | ' + intro,
      'Accept all cookies. ' + intro,
      'window.site = { title: "Test" }; ' + intro,
      'https://example.org/tracker ' + intro,
      'Navigation '.repeat(60),
    ]) {
      await getDb()
        .update(searchDocuments)
        .set({ mainContent: text })
        .where(eq(searchDocuments.id, id));
      expect(await card()).not.toHaveProperty('description');
    }
    await getDb()
      .update(searchDocuments)
      .set({ mainContent: intro, noindex: true })
      .where(eq(searchDocuments.id, id));
    expect(await card()).not.toHaveProperty('description');
  });
  it('uses the video channel on compact cards only and always prefers a supplied synopsis', async () => {
    const title = { source: 'oembed', extractedAt: new Date().toISOString() };
    await getDb()
      .insert(searchDocuments)
      .values({
        id: crypto.randomUUID(),
        canonicalUrl: urls[0],
        requestedUrl: urls[0],
        status: 'indexed',
        documentType: 'video',
        title: 'Night skies',
        publisherName: 'Video',
        authors: [{ name: 'Astronomy Lab' }],
        fieldEvidence: { title },
      });
    const read = async (full = false) =>
      (await bodyOf(await resolve([urls[0]], 0, undefined, full))).data[0].document;
    expect(await read()).toMatchObject({
      description: 'Astronomy Lab · Video',
      evidence: { title, description: { ...title, selector: 'author_name' } },
    });
    expect(await read(true)).not.toHaveProperty('description');
    await getDb()
      .update(searchDocuments)
      .set({ description: 'Watch the night sky.' })
      .where(eq(searchDocuments.canonicalUrl, urls[0]));
    expect(await read()).toMatchObject({
      description: 'Watch the night sky.',
      evidence: { title },
    });
    await getDb()
      .update(searchDocuments)
      .set({ description: null, authors: [{ name: 'https://example.net/tracker' }] })
      .where(eq(searchDocuments.canonicalUrl, urls[0]));
    expect(await read()).not.toHaveProperty('description');
  });

  it('keeps the document but does not advertise an image known to be unavailable', async () => {
    const imageUrl = 'https://resolve-test.example/' + crypto.randomUUID() + '.png';
    const key = imageKey(imageUrl);
    await getDb().insert(imageCache).values({ key, sourceUrl: imageUrl, status: 'missing' });
    try {
      await getDb().insert(searchDocuments).values({
        id: crypto.randomUUID(),
        canonicalUrl: urls[0],
        requestedUrl: urls[0],
        status: 'indexed',
        title: 'Winter soup',
        imageUrl,
      });
      const result = await bodyOf(await resolve([urls[0]], 0, undefined, false));
      expect(result.data[0].document?.title).toBe('Winter soup');
      expect(result.data[0].document).not.toHaveProperty('imageUrl');
    } finally {
      await getDb().delete(imageCache).where(eq(imageCache.key, key));
    }
  });

  it('concurrent overlapping reads reuse each pending URL across API replicas', async () => {
    const { scopes: _externalScopes, ...identity } = principal;
    principal = { ...identity, authority: 'first_party' };
    const responses = await Promise.all([
      resolve([urls[0], urls[1], urls[0]]),
      resolve([urls[1], urls[2]]),
      resolve([urls[0]]),
    ]);
    expect(responses.map((response) => response.status)).toEqual([202, 202, 202]);
    const bodies = await Promise.all(responses.map((response) => bodyOf(response)));
    const pages = await getDb()
      .select({ url: crawlPages.url })
      .from(crawlPages)
      .innerJoin(crawlJobs, eq(crawlJobs.id, crawlPages.jobId))
      .where(eq(crawlJobs.ownerAccountId, owner));
    expect(pages.map((page) => page.url).sort()).toEqual(urls);
    expect(bodies[0].data[1].operationId).toBe(bodies[1].data[0].operationId);
    expect(bodies[0].data[0].operationId).toBe(bodies[2].data[0].operationId);
  });
  it("does not borrow another application's operation", async () => {
    const first = await bodyOf(await resolve([urls[0]]));
    principal = { ...principal, applicationId: 'app-b' };
    const second = await bodyOf(await resolve([urls[0]]));
    expect(second.data[0].operationId).not.toBe(first.data[0].operationId);
  });
  it('keeps resolved documents in a mixed response when active crawl quota is full', async () => {
    await resolve([urls[1]]);
    await resolve([urls[2]]);
    await getDb().insert(searchDocuments).values({
      id: crypto.randomUUID(),
      canonicalUrl: urls[0],
      requestedUrl: urls[0],
      status: 'indexed',
      title: 'Already fetched',
    });
    const response = await resolve([urls[0], 'https://resolve-test.example/new']);
    expect(response.status).toBe(200);
    const body = await bodyOf(response);
    expect(body.data[0].document.title).toBe('Already fetched');
    expect(body.data[1]).toMatchObject({
      status: 'throttled',
      error: { code: 'active_crawl_quota_exceeded', retryable: true },
    });
    expect(body.data[1].operationId).toBeUndefined();
    const visible = await resolve(
      [urls[0], 'https://resolve-test.example/new-city-garden'],
      0,
      undefined,
      false,
      true,
    );
    expect((await bodyOf(visible)).data[1]).toMatchObject({
      status: 'throttled',
      document: { status: 'discovered', title: 'New city garden' },
    });
  });
  it('still rejects an entirely unqueued request when active quota is full', async () => {
    await resolve([urls[0]]);
    await resolve([urls[1]]);
    expect((await resolve([urls[2]])).status).toBe(429);
    expect((await resolve([urls[0]])).status).toBe(202);
  });
  it("never throttles one of Oxy's own applications on active crawls", async () => {
    // No active-crawl quota, so its live operations are not even counted.
    const { scopes: _externalScopes, ...identity } = principal;
    principal = { ...identity, authority: 'first_party' };
    for (const url of urls) expect((await resolve([url])).status).toBe(202);
    const live = await getDb()
      .select({ id: crawlJobs.id })
      .from(crawlJobs)
      .where(eq(crawlJobs.ownerAccountId, owner));
    expect(live).toHaveLength(urls.length);
  });
  it('replays explicit keys without confusing work borrowed from another batch', async () => {
    const borrowed = await bodyOf(await resolve([urls[0]]));
    const first = await bodyOf(await resolve([urls[0], urls[1]], 0, 'stable-client-key'));
    const repeated = await bodyOf(await resolve([urls[1], urls[0]], 0, 'stable-client-key'));
    expect(repeated.data.map((item) => item.operationId)).toEqual(
      first.data.map((item) => item.operationId).reverse(),
    );
    await getDb()
      .update(crawlJobs)
      .set({ status: 'failed' })
      .where(eq(crawlJobs.id, borrowed.data[0].operationId));
    const afterFailure = await bodyOf(await resolve([urls[0], urls[1]], 0, 'stable-client-key'));
    expect(afterFailure.data.map((item) => item.status)).toEqual(['queued', 'queued']);
    expect(afterFailure.data[0].operationId).not.toBe(borrowed.data[0].operationId);
    expect(afterFailure.data[1].operationId).toBe(first.data[1].operationId);
  });
  it('promotes a currently requested queued page without changing retry schedules or unrelated bulk pages', async () => {
    const queued = await fetch(`${origin}/index/urls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'bulk-import' },
      body: JSON.stringify({ urls }),
    });
    expect(queued.status).toBe(202);
    const pages = await getDb()
      .select()
      .from(crawlPages)
      .innerJoin(crawlJobs, eq(crawlJobs.id, crawlPages.jobId))
      .where(eq(crawlJobs.ownerAccountId, owner));
    const retry = pages.find((row) => row.clarity_crawl_pages.url === urls[1]).clarity_crawl_pages;
    const future = new Date(Date.now() + 60000);
    await getDb()
      .update(crawlPages)
      .set({ status: 'retry', attemptCount: 1, availableAt: future })
      .where(eq(crawlPages.id, retry.id));
    await resolve([urls[0], urls[1]]);
    const updated = await getDb()
      .select({
        url: crawlPages.url,
        priority: crawlPages.priority,
        availableAt: crawlPages.availableAt,
      })
      .from(crawlPages)
      .innerJoin(crawlJobs, eq(crawlJobs.id, crawlPages.jobId))
      .where(eq(crawlJobs.ownerAccountId, owner));
    expect(updated.find((row) => row.url === urls[0]).priority).toBe(1);
    expect(updated.find((row) => row.url === urls[1])).toMatchObject({
      priority: 1,
      availableAt: future,
    });
    expect(updated.find((row) => row.url === urls[2]).priority).toBe(0);
  });
  it('puts a waiting reader ahead of background warming, and never lowers it', async () => {
    const priorities = async () =>
      new Map(
        (
          await getDb()
            .select({ url: crawlPages.url, priority: crawlPages.priority })
            .from(crawlPages)
            .innerJoin(crawlJobs, eq(crawlJobs.id, crawlPages.jobId))
            .where(eq(crawlJobs.ownerAccountId, owner))
        ).map((row) => [row.url, row.priority]),
      );

    // Background warming (no wait) queues both at the background tier.
    await resolve([urls[0], urls[1]]);
    expect(await priorities()).toEqual(
      new Map([
        [urls[0], 1],
        [urls[1], 1],
      ]),
    );

    // A reader waits on one of them: it moves ahead of the background work.
    // The wait is short and nothing crawls here, so it runs to its deadline.
    await resolve([urls[0]], 50);
    expect((await priorities()).get(urls[0])).toBe(2);
    expect((await priorities()).get(urls[1])).toBe(1);

    // A visible card asynchronously promoted without a wait reuses its job.
    const queued = await bodyOf(await resolve([urls[1]]));
    const visible = await resolve([urls[1]], 0, undefined, false, true);
    expect(visible.status).toBe(202);
    expect((await bodyOf(visible)).data[0].operationId).toBe(queued.data[0].operationId);
    expect((await priorities()).get(urls[1])).toBe(2);

    // A later background resolve of the same URL does not demote it.
    await resolve([urls[0]]);
    expect((await priorities()).get(urls[0])).toBe(2);

    // A new URL a reader waits on starts at the waiting tier.
    await resolve([urls[2]], 50);
    expect((await priorities()).get(urls[2])).toBe(2);
  });

  it('can retry a failed operation instead of reusing it forever', async () => {
    const first = await bodyOf(await resolve([urls[0]]));
    await getDb()
      .update(crawlJobs)
      .set({ status: 'failed' })
      .where(eq(crawlJobs.id, first.data[0].operationId));
    const next = await bodyOf(await resolve([urls[0]]));
    expect(next.data[0].operationId).not.toBe(first.data[0].operationId);
  });

  it('reports a recently failed URL as failed instead of queueing a new crawl each read', async () => {
    const first = await bodyOf(await resolve([urls[0]]));
    await getDb()
      .update(crawlPages)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(crawlPages.jobId, first.data[0].operationId));
    await getDb()
      .update(crawlJobs)
      .set({ status: 'failed' })
      .where(eq(crawlJobs.id, first.data[0].operationId));

    const response = await resolve([urls[0]]);
    const [result] = (await bodyOf(response)).data;

    expect(response.status).toBe(200);
    expect(result).toMatchObject({
      status: 'failed',
      error: { code: 'fetch_failed', retryable: false },
    });
    expect(result.operationId).toBeUndefined();
  });

  it('reports a transient ending as retryable and a removed page as removed', async () => {
    const first = await bodyOf(await resolve([urls[0], urls[1]]));
    const ended = async (url: string, values: Partial<typeof crawlPages.$inferInsert>) =>
      getDb()
        .update(crawlPages)
        .set({ ...values, updatedAt: new Date() })
        .where(and(eq(crawlPages.jobId, first.data[0].operationId), eq(crawlPages.url, url)));
    await ended(urls[0], { status: 'failed', lastErrorCode: 'fetch_unavailable' });
    await ended(urls[1], { status: 'succeeded', lastErrorCode: 'http_gone' });
    await getDb()
      .update(crawlJobs)
      .set({ status: 'partial' })
      .where(eq(crawlJobs.id, first.data[0].operationId));

    const [unavailable, removed] = (await bodyOf(await resolve([urls[0], urls[1]]))).data;

    expect(unavailable).toMatchObject({
      status: 'failed',
      error: { code: 'fetch_unavailable', retryable: true },
    });
    expect(unavailable.error?.retryAfterSeconds).toBeGreaterThan(1700);
    expect(unavailable.error?.retryAfterSeconds).toBeLessThanOrEqual(1800);
    await getDb()
      .update(crawlPages)
      .set({ updatedAt: new Date(Date.now() - 29 * 60_000) })
      .where(and(eq(crawlPages.jobId, first.data[0].operationId), eq(crawlPages.url, urls[0])));
    const [later] = (await bodyOf(await resolve([urls[0]]))).data;
    expect(later.error?.retryAfterSeconds).toBeGreaterThan(0);
    expect(later.error?.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(removed.error?.retryAfterSeconds).toBeUndefined();
    expect(removed).toMatchObject({
      status: 'removed',
      error: { code: 'http_gone', retryable: false },
    });
  });

  it('reuses the canonical preview for a new campaign URL without merging distinct articles', async () => {
    const campaign = urls[0] + '?utm_source=campaign';
    const different = urls[0] + '?article=2&utm_source=campaign';
    await getDb().insert(searchDocuments).values({
      id: crypto.randomUUID(),
      canonicalUrl: urls[0],
      requestedUrl: urls[0],
      status: 'indexed',
      title: 'Published',
      mainContent: 'Original text',
    });
    const result = await bodyOf(
      await resolve(
        [campaign, campaign, different, urls[0] + '?source=other'],
        0,
        undefined,
        false,
        true,
      ),
    );
    expect(result.data[0]).toMatchObject({
      url: campaign,
      status: 'indexed',
      document: { title: 'Published' },
    });
    expect(result.data[0]).not.toHaveProperty('operationId');
    expect(result.data[0].document).not.toHaveProperty('content');
    expect(result.data[1]).toEqual(result.data[0]);
    expect(result.data[2].status).toBe('queued');
    expect(result.data[3].status).toBe('queued');
    const full = (await bodyOf(await resolve([campaign]))).data[0];
    expect(full.status).toBe('queued');
    await getDb()
      .update(crawlPages)
      .set({ status: 'succeeded', lastErrorCode: 'http_gone' })
      .where(eq(crawlPages.jobId, full.operationId));
    const [gone] = (await bodyOf(await resolve([campaign], 0, undefined, false, true))).data;
    expect(gone.status).toBe('removed');
    expect(gone.document).toBeUndefined();
  });

  it('keeps visible titles provisional through a retry, with no synthetic card for a removal', async () => {
    const link = 'https://resolve-test.example/an-interesting-project';
    const background = await bodyOf(await resolve([link]));
    const job = background.data[0].operationId;
    expect(background.data[0].document).toBeUndefined();
    const read = async () =>
      (await bodyOf(await resolve([link], 0, undefined, false, true))).data[0];
    expect(await read()).toMatchObject({
      status: 'queued',
      operationId: job,
      document: {
        status: 'discovered',
        title: 'An interesting project',
        evidence: { title: { source: 'url' } },
      },
    });
    await getDb()
      .update(crawlPages)
      .set({ status: 'failed', lastErrorCode: 'fetch_failed' })
      .where(eq(crawlPages.jobId, job));
    await getDb().update(crawlJobs).set({ status: 'failed' }).where(eq(crawlJobs.id, job));
    expect(await read()).toMatchObject({
      status: 'failed',
      document: { status: 'failed', title: 'An interesting project' },
    });
    await getDb()
      .update(crawlPages)
      .set({ updatedAt: new Date(Date.now() - 7 * 60 * 60 * 1000) })
      .where(eq(crawlPages.jobId, job));
    const retry = await read();
    expect(retry).toMatchObject({
      status: 'queued',
      document: { status: 'discovered', title: 'An interesting project' },
    });
    await getDb()
      .update(crawlPages)
      .set({ status: 'succeeded', lastErrorCode: 'http_gone' })
      .where(eq(crawlPages.jobId, retry.operationId));
    const gone = await read();
    expect(gone.status).toBe('removed');
    expect(gone.document).toBeUndefined();
  });

  it('tries a failed URL again once the cooldown has passed', async () => {
    const first = await bodyOf(await resolve([urls[0]]));
    await getDb()
      .update(crawlPages)
      .set({ status: 'failed', updatedAt: new Date(Date.now() - 7 * 60 * 60 * 1000) })
      .where(eq(crawlPages.jobId, first.data[0].operationId));
    await getDb()
      .update(crawlJobs)
      .set({ status: 'failed' })
      .where(eq(crawlJobs.id, first.data[0].operationId));

    const next = await bodyOf(await resolve([urls[0]]));

    expect(next.data[0].status).toBe('queued');
    expect(next.data[0].operationId).not.toBe(first.data[0].operationId);
  });
});
