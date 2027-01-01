import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * How Clarity crawls a Shopify storefront: the REAL robots.txt reader and
 * `politeRead` (only the network, `safeFetch`, is replaced), asked for the very
 * requests the `shopify_storefront` provider makes. A store's robots.txt decides
 * what is read at all, its Crawl-delay spaces the requests it allows, and a store
 * that pushes back (429) is left alone rather than retried.
 */

interface Sent {
  url: string;
  at: number;
  userAgent: string | undefined;
}

const sent: Sent[] = [];
/** robots.txt per host: a string is a 200 body, a number is that status. */
const robots = new Map<string, string | number>();
/** What the store answers for a path it is asked for: a 200 body, or a status. */
const answers = new Map<string, string | number>();

vi.mock('@oxy.so/core/server', () => ({
  registrableApex: (host: string) => host.split('.').slice(-2).join('.'),
  safeFetch: vi.fn(async (url: string, options: { headers?: Record<string, string> }) => {
    sent.push({ url, at: Date.now(), userAgent: options.headers?.['User-Agent'] });
    const parsed = new URL(url);
    const answer =
      parsed.pathname === '/robots.txt'
        ? (robots.get(parsed.host) ?? 404)
        : (answers.get(`${parsed.host}${parsed.pathname}`) ?? 404);
    const [status, body] = typeof answer === 'number' ? [answer, ''] : [200, answer];
    return {
      status,
      response: Object.assign(Readable.from([Buffer.from(body)]), {
        headers: { 'content-type': 'application/json' },
      }),
    };
  }),
}));

// `poll.ts` imports the job feeds' storage; a crawl here touches none of it.
vi.mock('../../../jobs/projection.js', () => ({
  ingestJobPosting: vi.fn(),
  recordJobSighting: vi.fn(),
  storedJobFetch: vi.fn(),
}));
vi.mock('../../../jobs/feeds/presence.js', () => ({
  closeAbsentListings: vi.fn(),
  closeGoneListing: vi.fn(),
  recordFeedPresence: vi.fn(),
}));

const { politeRead } = await import('../../../jobs/feeds/poll.js');
const { FEED_USER_AGENT, clearRobotsCache } = await import('../../../jobs/feeds/robots.js');
const { shopifyStorefront } = await import('../providers.js');

let host = '';
let counter = 0;

/** Every request sent to the store itself, robots.txt aside. */
function storeRequests(): Sent[] {
  return sent.filter((request) => new URL(request.url).pathname !== '/robots.txt');
}

function serve(robotsTxt: string | number): void {
  robots.set(host, robotsTxt);
  answers.set(`${host}/meta.json`, JSON.stringify({ name: 'Shop', currency: 'EUR' }));
  answers.set(`${host}/products.json`, JSON.stringify({ products: [] }));
}

const readMeta = () => politeRead(shopifyStorefront.metaRequest(host)!, 0);
const readPage = (cursor?: string, pauseMs = 0) =>
  politeRead(shopifyStorefront.pageRequest(host, cursor), pauseMs);

describe('shopify_storefront crawl: robots.txt', () => {
  beforeEach(() => {
    sent.length = 0;
    robots.clear();
    answers.clear();
    clearRobotsCache();
    counter += 1;
    host = `store-${counter}.example`;
  });

  it('identifies itself as ClarityBot on robots.txt and on every read', async () => {
    serve('User-agent: *\nAllow: /\n');
    await readMeta();
    await readPage();
    expect(sent.map((request) => new URL(request.url).pathname)).toEqual([
      '/robots.txt',
      '/meta.json',
      '/products.json',
    ]);
    expect(sent.every((request) => request.userAgent === FEED_USER_AGENT)).toBe(true);
    expect(FEED_USER_AGENT).toMatch(/^ClarityBot\//u);
  });

  it('reads robots.txt once for every request of the walk, not once per request', async () => {
    serve('User-agent: *\nAllow: /\n');
    await readMeta();
    await readPage();
    await readPage('2');
    await readPage('3');
    expect(sent.filter((request) => request.url.endsWith('/robots.txt'))).toHaveLength(1);
  });

  it('does not request /products.json when the wildcard group disallows it', async () => {
    serve('User-agent: *\nDisallow: /products.json\n');
    await expect(readPage()).rejects.toThrow(/disallows \/products\.json/u);
    await expect(readPage('2')).rejects.toThrow(/disallows/u);
    expect(storeRequests()).toEqual([]);
    // /meta.json is a different path; the disallow does not reach it.
    await expect(readMeta()).resolves.toContain('EUR');
  });

  it('does not request /meta.json when robots.txt disallows it, and stops the walk there', async () => {
    serve('User-agent: *\nDisallow: /meta.json\n');
    await expect(readMeta()).rejects.toThrow(/disallows \/meta\.json/u);
    expect(storeRequests()).toEqual([]);
  });

  it('stays out of everything when the store disallows the whole site', async () => {
    serve('User-agent: *\nDisallow: /\n');
    await expect(readMeta()).rejects.toThrow(/disallows/u);
    await expect(readPage()).rejects.toThrow(/disallows/u);
    expect(storeRequests()).toEqual([]);
  });

  it('follows a group naming ClarityBot over the wildcard, in both directions', async () => {
    serve('User-agent: *\nDisallow: /\n\nUser-agent: ClarityBot\nAllow: /\nDisallow: /meta.json\n');
    await expect(readPage()).resolves.toContain('products');
    await expect(readMeta()).rejects.toThrow(/disallows \/meta\.json/u);

    clearRobotsCache();
    sent.length = 0;
    serve('User-agent: *\nAllow: /\n\nUser-agent: claritybot\nDisallow: /products.json\n');
    await expect(readPage()).rejects.toThrow(/disallows \/products\.json/u);
    expect(storeRequests()).toEqual([]);
  });

  it("honours a longer rule over a shorter one, and a wildcard's query patterns", async () => {
    serve(
      'User-agent: *\nDisallow: /products.json\nAllow: /products.json?limit=250&page=1\nDisallow: /*page=3\n',
    );
    await expect(readPage()).resolves.toContain('products');
    await expect(readPage('2')).rejects.toThrow(/disallows/u);
    await expect(readPage('3')).rejects.toThrow(/disallows/u);
    expect(storeRequests().map((request) => new URL(request.url).search)).toEqual([
      '?limit=250&page=1',
    ]);
  });

  it('reads nothing from a store that opts out of search (Content-Signal: search=no)', async () => {
    serve('User-agent: *\nAllow: /\nContent-Signal: search=no, ai-train=no\n');
    await expect(readMeta()).rejects.toThrow(/opts out of search/u);
    await expect(readPage()).rejects.toThrow(/opts out of search/u);
    expect(storeRequests()).toEqual([]);
  });

  it('reads nothing while robots.txt cannot be read, and everything when there is none', async () => {
    serve(404);
    await expect(readMeta()).resolves.toContain('EUR');

    clearRobotsCache();
    sent.length = 0;
    serve(503);
    await expect(readMeta()).rejects.toThrow(/robots\.txt .* could not be read/u);
    expect(storeRequests()).toEqual([]);
  }, 15_000);
});

describe('shopify_storefront crawl: light on the store', () => {
  beforeEach(() => {
    sent.length = 0;
    robots.clear();
    answers.clear();
    clearRobotsCache();
    counter += 1;
    host = `store-${counter}.example`;
  });

  it("spaces two reads by the store's Crawl-delay as they are sent, not as they were queued", async () => {
    // Crawl-delay 0.3 s with the provider's pause at 0.1 s: the older reading of the
    // delay left only ~0.2 s between the two requests.
    serve('User-agent: *\nCrawl-delay: 0.3\n');
    await readPage(undefined, 100);
    await readPage('2', 100);
    await readPage('3', 100);
    const [first, second, third] = storeRequests();
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(295);
    expect((third?.at ?? 0) - (second?.at ?? 0)).toBeGreaterThanOrEqual(295);
  });

  it('paces reads by its own pause when the store names no Crawl-delay', async () => {
    serve('User-agent: *\nAllow: /\n');
    await readPage(undefined, 120);
    await readPage('2', 120);
    const [first, second] = storeRequests();
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(115);
    // The provider's own pause is a shopper's, not a crawler's.
    expect(shopifyStorefront.pauseMs).toBeGreaterThanOrEqual(2_000);
  });

  it('asks for the largest page once, in one request per page, and nothing else', () => {
    const request = shopifyStorefront.pageRequest('shop.example', undefined);
    expect(request).toEqual({
      url: 'https://shop.example/products.json?limit=250&page=1',
      method: 'GET',
      accept: 'application/json',
    });
    expect(shopifyStorefront.metaRequest('shop.example')?.url).toBe(
      'https://shop.example/meta.json',
    );
    // A bounded walk: the rest of a large store waits for the next poll.
    expect(shopifyStorefront.pagesPerPoll).toBeLessThanOrEqual(40);
  });

  it('does not retry a store that answers 429, so one refusal is one request', async () => {
    serve('User-agent: *\nAllow: /\n');
    answers.set(`${host}/products.json`, 429);
    await expect(readPage()).rejects.toThrow(/feed responded 429/u);
    expect(storeRequests()).toHaveLength(1);
  });

  it('does not retry a store that answers 503 either', async () => {
    serve('User-agent: *\nAllow: /\n');
    answers.set(`${host}/products.json`, 503);
    await expect(readPage()).rejects.toThrow(/feed responded 503/u);
    expect(storeRequests()).toHaveLength(1);
  });
});
