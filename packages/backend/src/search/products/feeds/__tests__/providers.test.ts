import { describe, expect, it } from 'vitest';

import {
  ProductFeedSourceError,
  SHOPIFY_PAGE_SIZE,
  shopifyProductDocument,
  shopifyStorefront,
  STEAM_MAX_RESULTS,
  steamStore,
} from '../providers.js';

describe('shopify_storefront', () => {
  it('reads a domain in one spelling, whatever was typed', () => {
    expect(shopifyStorefront.canonicalIdentifier(' HTTPS://Shop.Example/collections/all ')).toBe(
      'shop.example',
    );
    expect(shopifyStorefront.canonicalIdentifier('not a domain')).toBeUndefined();
  });

  /** A product as `/products.json` serves it: photos, descriptions and all. */
  const served = {
    id: 7,
    title: 'Tee',
    handle: 'tee',
    body_html: '<p>The merchant wrote this.</p>',
    published_at: '2026-01-01T10:00:00+01:00',
    created_at: '2026-01-01T09:00:00+01:00',
    updated_at: '2026-02-01T09:00:00+01:00',
    vendor: 'Acme',
    product_type: 'Shirts',
    tags: ['summer'],
    options: [{ name: 'Size', position: 1, values: ['S', 'M'] }],
    images: [{ id: 1, src: 'https://cdn.shopify.com/tee.jpg', width: 800, height: 800 }],
    variants: [
      {
        id: 70,
        title: 'S',
        option1: 'S',
        sku: 'TEE-S',
        price: '19.99',
        compare_at_price: '24.99',
        available: true,
        featured_image: { id: 1, src: 'https://cdn.shopify.com/tee.jpg' },
        grams: 200,
      },
      { id: 71, title: 'M', price: '19.99', compare_at_price: null, available: false },
      'junk',
    ],
  };

  it('keeps of a product only its name, price, availability and source ids, keyed by its id', () => {
    const page = shopifyStorefront.parsePage(
      JSON.stringify({ products: [served, 'junk', { id: 'x' }] }),
      undefined,
    );
    expect(page.documents).toEqual([
      {
        externalId: '7',
        payload: {
          id: 7,
          title: 'Tee',
          handle: 'tee',
          updated_at: '2026-02-01T09:00:00+01:00',
          variants: [
            { id: 70, title: 'S', price: '19.99', compare_at_price: '24.99', available: true },
            { id: 71, title: 'M', price: '19.99', available: false },
          ],
        },
      },
    ]);
    // A short page is the last one.
    expect(page.nextCursor).toBeUndefined();
  });

  it('never keeps a photo or a description, whatever the store adds to the product', () => {
    const page = shopifyStorefront.parsePage(
      JSON.stringify({
        products: [
          {
            ...served,
            description: 'new field',
            image: { src: 'https://cdn.shopify.com/tee.jpg' },
            media: [{ preview_image: { src: 'https://cdn.shopify.com/tee.jpg' } }],
            body: 'text',
          },
        ],
      }),
      undefined,
    );
    const stored = JSON.stringify(page.documents);
    for (const forbidden of [
      'body_html',
      'merchant wrote',
      'images',
      'image',
      'featured_image',
      'media',
      'description',
      'cdn.shopify.com',
      '.jpg',
    ])
      expect(stored).not.toContain(forbidden);
    expect(page.documents[0]?.payload).toEqual(
      shopifyProductDocument(served as unknown as Record<string, unknown>),
    );
  });

  it('keeps a product without variants as one with an empty list', () => {
    expect(shopifyProductDocument({ id: 1, title: 'x', variants: 'nope' })).toEqual({
      id: 1,
      title: 'x',
      variants: [],
    });
  });

  it('asks for the next page while pages are full', () => {
    const products = Array.from({ length: SHOPIFY_PAGE_SIZE }, (_, index) => ({ id: index + 1 }));
    expect(shopifyStorefront.parsePage(JSON.stringify({ products }), '3').nextCursor).toBe('4');
    expect(shopifyStorefront.pageRequest('shop.example', '4').url).toBe(
      'https://shop.example/products.json?limit=250&page=4',
    );
  });

  it('refuses a store whose meta names no currency', () => {
    expect(
      shopifyStorefront.parseMeta(
        'shop.example',
        JSON.stringify({ name: 'Shop', currency: 'EUR' }),
      ),
    ).toEqual({
      name: 'Shop',
      currency: 'EUR',
    });
    expect(() =>
      shopifyStorefront.parseMeta('shop.example', JSON.stringify({ name: 'x' })),
    ).toThrow(ProductFeedSourceError);
  });

  it("keeps of a store's meta its name, domain and currency, not its description", () => {
    const meta = shopifyStorefront.parseMeta(
      'shop.example',
      JSON.stringify({
        id: 1,
        name: 'Shop',
        city: 'Madrid',
        country: 'ES',
        currency: 'EUR',
        domain: 'shop.example',
        url: 'https://shop.example',
        description: 'The merchant wrote this about the store.',
        ships_to_countries: ['ES'],
        money_format: '{{amount}}€',
        published_products_count: 12,
      }),
    );
    expect(meta).toEqual({
      name: 'Shop',
      country: 'ES',
      currency: 'EUR',
      domain: 'shop.example',
      url: 'https://shop.example',
    });
  });
});

describe('steam_store', () => {
  const row = (appId: string | null) =>
    `<a href="https://store.steampowered.com/app/${appId ?? 'b'}/x/?snr=1" ${
      appId ? `data-ds-appid="${appId}"` : 'data-ds-bundleid="9"'
    } class="search_result_row ds_collapse_flag"><span class="title">Game ${appId}</span></a>`;

  it('keeps each game row as rendered, keyed by app id, and skips bundles', () => {
    const body = JSON.stringify({
      results_html: `${row('10')}${row(null)}${row('20')}`,
      total_count: 3,
    });
    const page = steamStore.parsePage(body, undefined);
    expect(page.documents.map((document) => document.externalId)).toEqual(['10', '20']);
    expect(page.documents[0]?.payload).toEqual({
      html: expect.stringContaining('data-ds-appid="10"'),
    });
    expect(page.nextCursor).toBeUndefined();
  });

  it('walks Steam relevance order no deeper than its bound', () => {
    const rows = Array.from({ length: 100 }, (_, index) => row(String(index + 1))).join('');
    expect(
      steamStore.parsePage(JSON.stringify({ results_html: rows, total_count: 50_000 }), '0')
        .nextCursor,
    ).toBe('100');
    expect(
      steamStore.parsePage(
        JSON.stringify({ results_html: rows, total_count: 50_000 }),
        String(STEAM_MAX_RESULTS - 100),
      ).nextCursor,
    ).toBeUndefined();
  });

  it('names a market by country and derives its terms', () => {
    expect(steamStore.canonicalIdentifier('es')).toBe('ES');
    expect(steamStore.canonicalIdentifier('XX')).toBeUndefined();
    expect(steamStore.parseMeta('ES', null)).toEqual({
      country: 'ES',
      currency: 'EUR',
      language: 'spanish',
    });
    expect(steamStore.pageRequest('ES', '200').url).toContain('start=200');
  });
});
