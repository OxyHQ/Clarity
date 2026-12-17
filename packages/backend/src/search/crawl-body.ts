import { decodeBody } from './decode-body.js';
import { PageFetchError } from './fetch-failure.js';
import type { ExtractedDocument } from './extractor.js';

const maxBodyBytes = 5 * 1024 * 1024;
const endOfHead = /<\/head\s*>/i;

/** A page too large to index can still supply its complete sharing metadata.
 * Stop early when the size is known. A chunk crossing the cap can contain
 * the entire head, so retain its bounded prefix before closing the stream. */
export async function readCrawlBody(
  response: AsyncIterable<Uint8Array>,
  contentType: string,
  contentLength?: string,
) {
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  const pdf = mime === 'application/pdf';
  if (!pdf && mime !== 'text/html' && mime !== 'application/xhtml+xml')
    throw new PageFetchError('unsupported_content_type');
  const largeHtml = !pdf && Number(contentLength) > maxBodyBytes;
  let tail = '';
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = largeHtml;
  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const part = buffer.subarray(0, maxBodyBytes - bytes);
    if (part.length) chunks.push(part);
    bytes += part.length;
    // A publisher may inline megabytes of CSS before closing the head.
    // Scan each chunk once, retaining a few bytes for a split closing tag.
    // latin1 is only for early stopping. Validate after charset decoding
    // below, including for non-ASCII-compatible encodings such as UTF-16.
    if (largeHtml) {
      const probe = tail + part.toString('latin1');
      if (endOfHead.test(probe) || bytes === maxBodyBytes) break;
      tail = probe.slice(-16);
    }
    if (part.length < buffer.length) {
      truncated = true;
      break;
    }
  }
  if (pdf) return { kind: 'pdf' as const, body: Buffer.concat(chunks, bytes), bytes };
  const body = Buffer.concat(chunks, bytes);
  let html = decodeBody(body, contentType);
  if (truncated) {
    const end = endOfHead.exec(html);
    if (!end) throw new PageFetchError('response_too_large');
    html = html.slice(0, end.index + end[0].length);
  }
  return { kind: 'page' as const, html, bytes, headOnly: truncated };
}

/** A partial response supplies a card only. Do not index text, follow
 * links, project jobs or infer a canonical redirect from a partial page. */
export function metadataOnly(extracted: ExtractedDocument): ExtractedDocument {
  const { canonicalUrl: _canonical, ...evidence } = extracted.evidence;
  return {
    ...extracted,
    canonicalUrl: undefined,
    mainContent: undefined,
    structuredData: [],
    noindex: true,
    nofollow: true,
    documentType: 'page',
    evidence,
  };
}
