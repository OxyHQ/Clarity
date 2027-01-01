import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../../../db/index.js';
import { productFeedRecords, productFeeds } from '../../../../db/schema/index.js';
import { shopifyProductDocument } from '../providers.js';

/**
 * A product feed's whole life against a real database, with the network
 * replaced at `politeRead` (robots.txt and pacing are the job feeds' own,
 * proven there): registration is idempotent on the canonical source, a poll
 * stores documents and moves `changedAt` only when one changes, a finished walk
 * prunes what the store stopped listing, an EMPTY fresh walk prunes nothing,
 * and records page by external id.
 *
 * A `shopify_storefront` record holds only a product's name, price and
 * availability and the ids that tie it to its source: never its photos or its
 * descriptions, in the database whatever the store served, and migration
 * `0068_strip_shopify_storefront_records.sql` purges those an earlier poll stored.
 */

const pages = new Map<string, string>();
vi.mock('../../../jobs/feeds/poll.js', () => ({
  politeRead: vi.fn(async (request: { url: string }) => {
    const body = pages.get(request.url);
    if (body === undefined) throw new Error(`feed responded 404`);
    return body;
  }),
}));

const { politeRead } = await import('../../../jobs/feeds/poll.js');
const { listProductFeedRecords, pollProductFeed, registerProductFeed } = await import(
  '../feeds.js'
);

const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
const suite = databaseUrl ? describe : describe.skip;

const DOMAIN = `feeds-${Date.now()}.example`;
const META = `https://${DOMAIN}/meta.json`;
const PAGE_1 = `https://${DOMAIN}/products.json?limit=250&page=1`;

/** A product as `/products.json` serves it: photos and descriptions included. */
function served(id: number, title: string): Record<string, unknown> {
  return {
    id,
    title,
    handle: `product-${id}`,
    body_html: `<p>The merchant's description of ${title}.</p>`,
    vendor: 'Acme',
    product_type: 'Shirts',
    tags: ['summer'],
    updated_at: '2026-02-01T09:00:00+01:00',
    options: [{ name: 'Size', values: ['S', 'M'] }],
    images: [{ id: id * 10, src: `https://cdn.shopify.com/${id}.jpg`, width: 800 }],
    variants: [
      {
        id: id * 100,
        title: 'S',
        sku: `SKU-${id}`,
        price: '19.99',
        compare_at_price: null,
        available: true,
        featured_image: { src: `https://cdn.shopify.com/${id}.jpg` },
      },
    ],
  };
}

function serve(products: Array<Record<string, unknown>>): void {
  pages.set(META, JSON.stringify({ name: 'Feeds Shop', currency: 'EUR', country: 'ES' }));
  pages.set(PAGE_1, JSON.stringify({ products }));
}

async function feedRow(id: string) {
  const [row] = await getDb().select().from(productFeeds).where(eq(productFeeds.id, id));
  if (!row) throw new Error('feed missing');
  return row;
}

suite('product feeds (postgres)', () => {
  let feedId = '';

  beforeAll(async () => {
    connectPostgres(databaseUrl);
  });

  afterAll(async () => {
    if (feedId) await getDb().delete(productFeeds).where(eq(productFeeds.id, feedId));
    await closePostgres();
  });

  beforeEach(() => pages.clear());

  it('registers a source once, in its canonical spelling', async () => {
    const first = await registerProductFeed({
      kind: 'shopify_storefront',
      identifier: `https://${DOMAIN.toUpperCase()}/`,
    });
    const again = await registerProductFeed({ kind: 'shopify_storefront', identifier: DOMAIN });
    feedId = first.id;
    expect(again.id).toBe(first.id);
    expect(first.identifier).toBe(DOMAIN);
    expect(first.lastCompletedAt).toBeNull();
    await expect(
      registerProductFeed({ kind: 'shopify_storefront', identifier: 'nope' }),
    ).rejects.toMatchObject({
      status: 400,
    });
  });

  it('stores what the store lists, then prunes what it stopped listing', async () => {
    serve([served(1, 'A'), served(2, 'B')]);
    const first = await pollProductFeed(await feedRow(feedId));
    expect(first).toEqual({ stored: 2, complete: true });
    const stored = await listProductFeedRecords(feedId);
    expect(stored.records.map((record) => record.externalId)).toEqual(['1', '2']);
    expect(stored.feed.meta).toMatchObject({ currency: 'EUR' });
    expect(stored.feed.lastCompletedAt).not.toBeNull();
    const changedBefore = stored.records[0]?.changedAt;

    // Product 1 unchanged, product 2 withdrawn, product 3 new.
    serve([served(1, 'A'), served(3, 'C')]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await pollProductFeed(await feedRow(feedId));
    const after = await listProductFeedRecords(feedId);
    expect(after.records.map((record) => record.externalId)).toEqual(['1', '3']);
    expect(after.records[0]?.changedAt).toBe(changedBefore);
    expect(after.feed.recordsSeen).toBe(2);
  });

  it('stores no photo and no description, in the row itself', async () => {
    const rows = await getDb()
      .select()
      .from(productFeedRecords)
      .where(eq(productFeedRecords.feedId, feedId));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const stored = JSON.stringify(row.payload);
      expect(stored).not.toMatch(/image|body_html|description|cdn\.shopify\.com|\.jpg/u);
      expect(row.payload).toEqual({
        id: Number(row.externalId),
        title: expect.any(String),
        handle: `product-${row.externalId}`,
        updated_at: '2026-02-01T09:00:00+01:00',
        variants: [
          { id: Number(row.externalId) * 100, title: 'S', price: '19.99', available: true },
        ],
      });
    }
    // What the API serves is what is stored.
    const served = await listProductFeedRecords(feedId);
    expect(JSON.stringify(served)).not.toMatch(/image|body_html|description|cdn\.shopify\.com/u);
  });

  it('reads a store lightly: its meta once, then one request per page, and resumes without the meta', async () => {
    const read = vi.mocked(politeRead);
    read.mockClear();
    serve([served(1, 'A'), served(3, 'C')]);
    await pollProductFeed(await feedRow(feedId));
    expect(read.mock.calls.map(([request]) => request.url)).toEqual([META, PAGE_1]);

    // A walk cut short resumes from its cursor, on the meta it already holds.
    read.mockClear();
    const page2 = `https://${DOMAIN}/products.json?limit=250&page=2`;
    pages.set(
      PAGE_1,
      JSON.stringify({ products: Array.from({ length: 250 }, (_, i) => served(1000 + i, 'P')) }),
    );
    pages.set(page2, JSON.stringify({ products: [served(1, 'A')] }));
    const feed = await feedRow(feedId);
    await pollProductFeed(feed);
    expect(read.mock.calls.map(([request]) => request.url)).toEqual([META, PAGE_1, page2]);
    await getDb()
      .update(productFeeds)
      .set({ cursor: '2', walkStartedAt: new Date(), updatedAt: new Date() })
      .where(eq(productFeeds.id, feedId));
    read.mockClear();
    await pollProductFeed(await feedRow(feedId));
    expect(read.mock.calls.map(([request]) => request.url)).toEqual([page2]);
    // Leave the catalogue as the next tests expect it.
    serve([served(1, 'A'), served(3, 'C')]);
    await pollProductFeed(await feedRow(feedId));
  });

  it('prunes nothing when a fresh walk finds no products at all', async () => {
    serve([]);
    const outcome = await pollProductFeed(await feedRow(feedId));
    expect(outcome).toEqual({ stored: 0, complete: true });
    const page = await listProductFeedRecords(feedId);
    expect(page.records).toHaveLength(2);
    expect(page.feed.lastError).toMatch(/nothing was pruned/u);
  });

  it('pages by external id with a cursor it issued', async () => {
    const first = await listProductFeedRecords(feedId, { limit: 1 });
    expect(first.records.map((record) => record.externalId)).toEqual(['1']);
    expect(first.nextCursor).not.toBeNull();
    const second = await listProductFeedRecords(feedId, {
      limit: 1,
      cursor: first.nextCursor ?? '',
    });
    expect(second.records.map((record) => record.externalId)).toEqual(['3']);
    expect(second.nextCursor).toBeNull();
    const rows = await getDb()
      .select()
      .from(productFeedRecords)
      .where(eq(productFeedRecords.feedId, feedId));
    expect(rows).toHaveLength(2);
  });

  describe('migration 0068: purging what earlier polls stored', () => {
    const migration = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        '..',
        '..',
        '..',
        'drizzle',
        '0068_strip_shopify_storefront_records.sql',
      ),
      'utf8',
    );
    const statements = migration.split('--> statement-breakpoint');
    const legacyDomain = `legacy-${Date.now()}.example`;
    const steamId = `steam-${Date.now()}`;
    const ids: string[] = [];

    afterAll(async () => {
      if (ids.length > 0) await getDb().delete(productFeeds).where(inArray(productFeeds.id, ids));
    });

    async function run(): Promise<void> {
      for (const statement of statements) await getDb().execute(sql.raw(statement));
    }

    it('rewrites stored Shopify records to what the poller writes, leaves Steam alone, and is a no-op twice', async () => {
      const db = getDb();
      const legacy = served(5, 'Legacy');
      const odd = {
        id: 6,
        title: 'No variants',
        handle: 'no-variants',
        body_html: '<p>x</p>',
        images: [],
      };
      const legacyId = `legacy-feed-${Date.now()}`;
      const steam = {
        html: '<a class="search_result_row"><img src="https://cdn.steam/x.jpg"></a>',
      };
      ids.push(legacyId, steamId);
      await db.insert(productFeeds).values([
        {
          id: legacyId,
          kind: 'shopify_storefront',
          identifier: legacyDomain,
          meta: {
            name: 'Legacy Shop',
            currency: 'EUR',
            country: 'ES',
            description: 'The merchant wrote this about the store.',
            ships_to_countries: ['ES'],
          },
        },
        {
          id: steamId,
          kind: 'steam_store',
          identifier: 'ES',
          meta: { country: 'ES', currency: 'EUR' },
        },
      ]);
      const stamp = new Date('2026-01-01T00:00:00Z');
      await db.insert(productFeedRecords).values([
        {
          feedId: legacyId,
          externalId: '5',
          payload: legacy,
          contentHash: 'legacy-5',
          changedAt: stamp,
          lastSeenAt: stamp,
        },
        {
          feedId: legacyId,
          externalId: '6',
          payload: odd,
          contentHash: 'legacy-6',
          changedAt: stamp,
          lastSeenAt: stamp,
        },
        {
          feedId: steamId,
          externalId: '10',
          payload: steam,
          contentHash: 'steam-10',
          changedAt: stamp,
          lastSeenAt: stamp,
        },
      ]);

      await run();

      const rows = await db
        .select()
        .from(productFeedRecords)
        .where(inArray(productFeedRecords.feedId, [legacyId, steamId]));
      const byId = new Map(rows.map((row) => [`${row.feedId}/${row.externalId}`, row]));
      // The SQL and the poller agree on what a record is.
      expect(byId.get(`${legacyId}/5`)?.payload).toEqual(shopifyProductDocument(legacy));
      expect(byId.get(`${legacyId}/6`)?.payload).toEqual(shopifyProductDocument(odd));
      expect(
        JSON.stringify([...byId.values()].filter((row) => row.feedId === legacyId)),
      ).not.toMatch(/image|body_html|description|cdn\.shopify\.com|sku/u);
      // Hash and change date stay: the next walk stores the same payload and moves them once.
      expect(byId.get(`${legacyId}/5`)?.contentHash).toBe('legacy-5');
      expect(byId.get(`${legacyId}/5`)?.changedAt.toISOString()).toBe(stamp.toISOString());
      // Steam rows are another kind's and are kept as rendered.
      expect(byId.get(`${steamId}/10`)?.payload).toEqual(steam);

      const [feed] = await db.select().from(productFeeds).where(eq(productFeeds.id, legacyId));
      expect(feed?.meta).toEqual({ name: 'Legacy Shop', currency: 'EUR', country: 'ES' });
      const [steamFeed] = await db.select().from(productFeeds).where(eq(productFeeds.id, steamId));
      expect(steamFeed?.meta).toEqual({ country: 'ES', currency: 'EUR' });

      // Run again: nothing left to rewrite, so no row version is written.
      const version = async () =>
        (
          await db.execute(
            sql`select xmin::text as version from clarity_product_feed_records where feed_id = ${legacyId} and external_id = '5'`,
          )
        )[0]?.version;
      const before = await version();
      expect(before).toBeTruthy();
      await run();
      expect(await version()).toBe(before);
    });
  });
});
