import { reindexCause } from '../preview-reindex.js';
import { describe, expect, it } from 'vitest';
import { metadataOnly, readCrawlBody } from '../crawl-body.js';
import { extractDocument } from '../extractor.js';

const url = 'https://example.org/article';
const cap = 5 * 1024 * 1024;
const head =
  '<html><head><meta property="og:title" content="Café"><meta name="description" content="Article summary"><meta property="og:image" content="/cover.jpg"><link rel="canonical" href="/other"></head>';
async function* stream(...chunks: Buffer[]) {
  yield* chunks;
}

describe('bounded crawl body', () => {
  it('keeps only publisher metadata on an oversized HTML page, then closes the stream', async () => {
    let closed = false;
    async function* input() {
      try {
        yield Buffer.from(head.slice(0, -3), 'latin1');
        yield Buffer.concat([
          Buffer.from(head.slice(-3) + '<body>ignored'),
          Buffer.alloc(512 * 1024),
        ]);
        throw new Error('continued reading after the metadata limit');
      } finally {
        closed = true;
      }
    }
    const result = await readCrawlBody(input(), 'text/html; charset=windows-1252', String(cap + 1));
    expect(closed).toBe(true);
    if (result.kind !== 'page') throw new Error('expected metadata');
    expect(result.headOnly).toBe(true);
    expect(result.html).toBe(head);
    expect(result.bytes).toBe(512 * 1024);
    const doc = metadataOnly(extractDocument(result.html, url));
    expect(doc).toMatchObject({
      title: 'Café',
      description: 'Article summary',
      imageUrl: 'https://example.org/cover.jpg',
      noindex: true,
      nofollow: true,
      structuredData: [],
    });
    expect(doc.mainContent).toBeUndefined();
    expect(doc.canonicalUrl).toBeUndefined();
    expect(doc.evidence.canonicalUrl).toBeUndefined();
  });
  it('salvages an unannounced large page even when its first chunk crosses the limit', async () => {
    const chunk = Buffer.alloc(cap + 1);
    chunk.write(head);
    expect(await readCrawlBody(stream(chunk), 'text/html')).toMatchObject({
      kind: 'page',
      html: head,
      bytes: cap,
      headOnly: true,
    });
  });
  it('rejects an incomplete head and non-HTML MIME lookalikes', async () => {
    await expect(
      readCrawlBody(stream(Buffer.from('<head><title>broken')), 'text/html', String(cap + 1)),
    ).rejects.toThrow('response_too_large');
    await expect(readCrawlBody(stream(Buffer.from(head)), 'text/html-junk')).rejects.toThrow(
      'unsupported_content_type',
    );
  });
  it('keeps regular HTML and XHTML bodies and exactly the allowed PDF prefix', async () => {
    const html = head + '<body>complete</body></html>';
    for (const mime of ['Text/HTML', 'application/xhtml+xml; charset=utf-8']) {
      expect(await readCrawlBody(stream(Buffer.from(html)), mime)).toMatchObject({
        kind: 'page',
        html,
        headOnly: false,
      });
    }
    const pdf = await readCrawlBody(
      stream(Buffer.alloc(cap - 1), Buffer.from('abc')),
      'application/pdf',
    );
    if (pdf.kind !== 'pdf') throw new Error('expected PDF');
    expect(pdf.bytes).toBe(cap);
    expect(pdf.body.at(-1)).toBe(97);
  });
});

it('targets only oversized failures for a size-limited repair', () => {
  const failed = { url, status: 'failed', detail: 'response_too_large' };
  expect(reindexCause(failed, ['oversized'])).toBe('oversized');
  expect(reindexCause({ ...failed, detail: 'http_status_403' }, ['oversized'])).toBeUndefined();
  expect(reindexCause({ ...failed, status: 'succeeded' }, ['oversized'])).toBeUndefined();
});
