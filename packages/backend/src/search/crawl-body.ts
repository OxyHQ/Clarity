import { decodeBody } from './decode-body.js';
import { PageFetchError } from './fetch-failure.js';
import type { ExtractedDocument } from './extractor.js';

const maxBodyBytes = 5 * 1024 * 1024;
const maxHeadBytes = 512 * 1024;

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
  const limit = largeHtml ? maxHeadBytes : maxBodyBytes;
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = largeHtml;
  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const take = Math.min(buffer.length, limit - bytes);
    if (take) chunks.push(buffer.subarray(0, take));
    bytes += take;
    if (take < buffer.length || (largeHtml && bytes === limit)) {
      truncated = true;
      break;
    }
  }
  if (pdf) return { kind: 'pdf' as const, body: Buffer.concat(chunks, bytes), bytes };
  const body = Buffer.concat(chunks, truncated ? Math.min(bytes, maxHeadBytes) : bytes);
  let html = decodeBody(body, contentType);
  if (truncated) {
    const end = /<\/head\s*>/i.exec(html);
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
