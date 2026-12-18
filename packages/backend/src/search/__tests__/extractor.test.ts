import { describe, expect, it } from 'vitest';
import { declaredIconUrl, extractDocument, isDeclared } from '../extractor.js';

describe('extractDocument', () => {
  it('classifies a nested news article ahead of its embedded video and avoids hidden posters', () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"VideoObject"},{"@type":"NewsArticle","headline":"Night sky"}]}</script>
      <article><video hidden poster="/ad"></video><video poster="javascript:bad"></video><video poster="/cover.webp"></video></article>`;
    expect(extractDocument(html, 'https://example.com/a')).toMatchObject({
      documentType: 'news',
      title: 'Night sky',
      imageUrl: 'https://example.com/cover.webp',
    });
  });

  it('resolves only the image referenced by the subject in a JSON-LD graph', () => {
    const html = `<script type="application/ld+json">{"@graph":[
      {"@type":"ImageObject","@id":"#logo","url":"/logo.png"},
      {"@type":"WebPage","primaryImageOfPage":{"@id":"#hero"}},
      {"@type":"ImageObject","@id":"#hero","contentUrl":"/cover.webp"}
    ]}</script>`;
    const base = 'https://example.com/a';
    const result = extractDocument(html, base);
    expect(result.imageUrl).toBe('https://example.com/cover.webp');
    expect(result.evidence.imageUrl?.source).toBe('json_ld');
    expect(extractDocument(html.replace('#hero', '#missing'), base).imageUrl).toBeUndefined();
  });

  it.each([
    '<script type="application/ld+json">{"@type":"NewsArticle","image":[{}, "data:bad", {"contentUrl":"/cover"}]}</script>',
    '<head><link itemprop="thumbnailUrl" href="/cover"></head>',
    '<article><img fetchpriority="high" src="/cover"></article>',
    '<article><figure><img data-original="/cover" src="/blank"></figure></article>',
    '<main><picture><source srcset="/large 2x, /cover 1x"><img src="/blank"></picture></main>',
  ])('uses the declared cover from %s', (html) => {
    expect(extractDocument(html, 'https://example.com/a').imageUrl).toBe(
      'https://example.com/cover',
    );
  });

  it('keeps the first usable declaration, regardless of case, attribute or duplicates', () => {
    const result = extractDocument(
      `<head>
      <meta property="twitter:title" content="Lower priority">
      <meta property="og:title" content=" "><meta name="OG:TITLE" content="A recipe">
      <meta property="TWITTER:description" content="Delicious">
      <meta property="og:image" content="data:image/png;base64,abc">
      <meta property="og:image" content="https://user@example.com/img">
      <meta name="og:image" content="/soup.jpg">
      <meta name="robots" content="index"><meta name="ROBOTS" content="noindex">
    </head><body></body>`,
      'https://example.com/a',
    );
    expect(result).toMatchObject({
      title: 'A recipe',
      description: 'Delicious',
      imageUrl: 'https://example.com/soup.jpg',
      noindex: true,
    });
    for (const key of ['title', 'description', 'imageUrl'])
      expect(isDeclared(result.evidence[key])).toBe(true);
  });

  it.each([
    '<div role="main"><figure><img src="/cover"></figure></div>',
    '<head><link rel="preload" as="image" fetchpriority="high" href="/cover"></head>',
    '<head><link rel="preload" as="image" fetchpriority="high" imagesrcset="/large 1920w, /cover 720w, /small 240w"></head>',
    '<head><link rel="preload" as="image" fetchpriority="high" imagesrcset="data:image/png,abc"><link rel="preload" as="image" fetchpriority="high" imagesrcset="/large 2x, /cover 1x" href="/large"></head>',
    '<div role="main"><figure><video poster="/cover"></video></figure></div>',
    '<article><img width="720" height="420" data-src="/cover" src="/lazy"></article>',
    '<div itemprop="articleBody"><img width="720" height="420" src="/cover"></div>',
  ])('finds a prominent cover on %s', (html) => {
    expect(extractDocument(html, 'https://example.com').imageUrl).toBe('https://example.com/cover');
  });
  it('ignores small thumbnails, ads, hidden images and branding before a plain article photo', () => {
    const result = extractDocument(
      '<article><img width="650" height="45" src="/banner"><header><img width="320" height="240" src="/logo"></header><aside><img width="640" height="480" src="/ad"></aside><img width="100%" height="480" src="/placeholder"><img width="640" height="480" src="/lead"></article>',
      'https://example.com',
    );
    expect(result.imageUrl).toBe('https://example.com/lead');
  });
  it('recovers short semantic articles without taking a tracking pixel or a hidden image', () => {
    const result = extractDocument(
      `<body><article><h1>A recipe for soup</h1>
      <p>Prepare the vegetables and simmer over low heat for half an hour.</p>
      <figure><img width="1" src="/pixel"><img hidden src="/ad"><img src="data:image/png,abc" data-src="/soup.jpg"></figure>
      </article></body>`,
      'https://example.com/a',
    );
    expect(result).toMatchObject({
      title: 'A recipe for soup',
      imageUrl: 'https://example.com/soup.jpg',
    });
    expect(result.description).toContain('Prepare the vegetables');
    expect(isDeclared(result.evidence.imageUrl)).toBe(false);
  });

  it('recovers a bounded responsive hero without picking tracking pixels or hidden pictures', () => {
    const base = 'https://example.com/news';
    const html =
      '<article><picture hidden><img src="/ad.jpg"></picture><picture><source srcset="/tiny 64w, /big 1920w, /card 720w, /small 320w"><img src="data:image/png,abc"></picture></article>';
    expect(extractDocument(html, base).imageUrl).toBe('https://example.com/card');
    expect(
      extractDocument('<meta property="og:image" content="/preferred">' + html, base).imageUrl,
    ).toBe('https://example.com/preferred');
    expect(
      extractDocument('<main><img itemprop="image" data-lazy-src="/cover"></main>', base).imageUrl,
    ).toBe('https://example.com/cover');
    expect(
      extractDocument(
        '<article><figure><img data-srcset="javascript:bad 700w, https://user@example.com/img 900w, /tiny 60w"></figure></article>',
        base,
      ).imageUrl,
    ).toBeUndefined();
  });

  it('extracts canonical metadata, JSON-LD and readable content', () => {
    const result = extractDocument(
      `<!doctype html><html lang="es"><head>
      <title>Fallback</title><meta property="og:title" content="Titular">
      <meta name="description" content="Resumen"><link rel="canonical" href="/article">
      <meta property="og:url" content="https://example.com/article">
      <meta name="author" content="Meta Writer">
      <script type="application/ld+json">{"@type":"NewsArticle","headline":"Titular","author":[{"@type":"Person","name":"By Ana Ruiz","url":"https://example.com/ana"},"Ana Ruiz","https://example.com/x"]}</script>
      </head><body><article><h1>Titular</h1><p>${'Contenido útil. '.repeat(40)}</p></article></body></html>`,
      'https://example.com/source',
    );
    expect(result).toMatchObject({
      title: 'Titular',
      description: 'Resumen',
      canonicalUrl: 'https://example.com/article',
      language: 'es',
      documentType: 'news',
      noindex: false,
    });
    expect(result.authors).toEqual([{ name: 'Ana Ruiz', url: 'https://example.com/ana' }]);
    expect(result.mainContent).toContain('Contenido útil');
    expect(result.structuredData).toHaveLength(1);
  });

  it('reads markup that opens before its root, declared metadata first, and only a canonical naming this page', () => {
    const result = extractDocument(
      `\n  <!DOCTYPE html>\n<html><head><title>Watch - Site</title>
      <meta name="twitter:title" content="Card title"><meta name="description" content="Meta summary">
      <link rel="canonical" href="https://example.com/undefined">
      <link rel="alternate" type="application/json+oembed" href="/oembed?url=x">
      <script type="application/ld+json">{"@type":"VideoObject","name":"Video","thumbnailUrl":"/thumb.jpg"}</script>
      </head><body><p>Body</p></body></html>`,
      'https://www.example.com/watch?v=1',
    );
    expect(result).toMatchObject({
      title: 'Card title',
      description: 'Meta summary',
      imageUrl: 'https://www.example.com/thumb.jpg',
      oembedUrl: 'https://www.example.com/oembed?url=x',
      canonicalUrl: undefined,
    });
    expect(result.evidence.title).toMatchObject({ selector: 'meta[name="twitter:title"]' });
    expect(result.evidence.imageUrl).toMatchObject({ source: 'json_ld' });
  });

  it('honours noindex and nofollow', () => {
    const result = extractDocument(
      '<html><head><meta name="robots" content="noindex,nofollow"></head><body>Hidden</body></html>',
      'https://example.com',
    );
    expect(result).toMatchObject({ noindex: true, nofollow: true });
  });

  it('ignores a declared canonical URL too long to be stored', () => {
    const result = extractDocument(
      `<html><head><link rel="canonical" href="/play?state=${'a'.repeat(3_000)}"></head><body>Body</body></html>`,
      'https://example.com/play',
    );
    expect(result.canonicalUrl).toBeUndefined();
  });
});

describe('declaredIconUrl', () => {
  it("reads the icon from the page's head, as extractDocument does", () => {
    const html = `<html><head><link rel="shortcut icon" href="/brand.png"></head><body>${'<p>Body</p>'.repeat(50)}<link rel="icon" href="/body.png"></body></html>`;
    expect(declaredIconUrl(html, 'https://example.com/')).toBe('https://example.com/brand.png');
    expect(declaredIconUrl(html, 'https://example.com/')).toBe(
      extractDocument(html, 'https://example.com/').faviconUrl,
    );
    expect(declaredIconUrl('<html><head></head><body></body></html>', 'https://example.com/')).toBe(
      undefined,
    );
  });
});

describe('federated instance home pages', () => {
  const origin = 'https://social.example.org';
  function shell(changes: Record<string, unknown> = {}, head = '') {
    const data = Buffer.from(
      JSON.stringify({
        uri: origin,
        title: 'Red compartida',
        description: 'Comunidad de fotografía',
        thumbnail: '/instance/thumbnail.jpeg',
        ...changes,
      }),
    ).toString('base64');
    return `<html><head>${head}<script id="initial-results" type="application/json">${JSON.stringify({ '/api/v1/instance': data })}</script></head><body></body></html>`;
  }
  it('uses the public embedded response without requesting scripts or storing initial state', () => {
    const document = extractDocument(shell(), origin);
    expect(document).toMatchObject({
      title: 'Red compartida',
      description: 'Comunidad de fotografía',
      imageUrl: origin + '/instance/thumbnail.jpeg',
      evidence: {
        title: { source: 'html', selector: 'script#initial-results[type="application/json"]' },
      },
    });
    expect(document.structuredData).toEqual([]);
  });
  it('preserves explicit cards and robots directives and validates the image', () => {
    const document = extractDocument(
      shell(
        { thumbnail: 'javascript:void(0)' },
        '<meta property="og:title" content="Official"><meta name="robots" content="noindex">',
      ),
      origin,
    );
    expect(document.title).toBe('Official');
    expect(document.noindex).toBe(true);
    expect(document.imageUrl).toBeUndefined();
  });
  it('rejects a different host, non-home routes, malformed and oversized scripts', () => {
    for (const url of [origin + '/notice/1', origin + '/?post=abc', 'https://other.example.org']) {
      expect(extractDocument(shell(), url).title).toBeUndefined();
    }
    for (const html of [
      shell({ title: 'a'.repeat(70000) }),
      shell({ uri: 'broken' }),
      shell().replace('{"', '!{"'),
    ]) {
      expect(extractDocument(html, origin).title).toBeUndefined();
    }
  });
});
