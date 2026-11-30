import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../db/index.js';
import { searchDocuments, searchHosts } from '../../db/schema/index.js';
import { chunkText, replaceDocumentChunks } from '../chunking.js';
import { findDocument, findDocumentByUrl } from '../document-search.js';
import { withPageText } from '../page-text.js';
import { iconHostsOf, publicDocument } from '../public-document.js';

/**
 * `GET /v1/documents/:id` and `/by-url` read the page text and the site icon
 * together. They answer byte for byte what reading them one after the other
 * answered, which {@link sequentialRead} keeps verbatim.
 */
const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
const suite = databaseUrl ? describe : describe.skip;
const run = crypto.randomUUID();
const iconHost = `${run}.icons.example`;
const plainHost = `${run}.plain.example`;
const ids: string[] = [];
const text = Array.from({ length: 1_200 }, (_, index) => `word${index}`).join(' ');

/** The read before this change: the row, then its text, then its icon. */
async function sequentialRead(id: string) {
  const [row] = await getDb()
    .select()
    .from(searchDocuments)
    .where(eq(searchDocuments.id, id))
    .limit(1);
  if (!row) return undefined;
  const [document] = await withPageText(getDb(), [row]);
  return publicDocument(document, await iconHostsOf([document]));
}

async function insertDocument(
  host: string,
  values: { mainContent: string | null; chunked?: string; imageUrl?: string },
): Promise<{ id: string; url: string }> {
  const id = crypto.randomUUID();
  const url = `https://${host}/${id}`;
  await getDb()
    .insert(searchDocuments)
    .values({
      id,
      requestedUrl: url,
      canonicalUrl: url,
      status: 'indexed',
      documentType: 'article',
      title: `Title ${id}`,
      description: 'A description',
      language: 'en',
      publisherName: 'Publisher',
      authors: [{ name: 'Ada', url: 'https://example.com/ada' }],
      publishedAt: new Date('2026-11-01T08:00:00.000Z'),
      modifiedAt: new Date('2026-11-02T08:00:00.000Z'),
      indexedAt: new Date('2026-11-03T08:00:00.000Z'),
      imageUrl: values.imageUrl,
      mainContent: values.mainContent,
      fieldEvidence: { title: 'og:title' },
    });
  if (values.chunked)
    await replaceDocumentChunks(getDb(), id, chunkText(values.chunked), undefined, 'test-chunker');
  ids.push(id);
  return { id, url };
}

suite('a document read on PostgreSQL', () => {
  beforeAll(async () => {
    if (new URL(databaseUrl).pathname.slice(1) !== 'clarity_ci')
      throw new Error('integration tests require database clarity_ci');
    connectPostgres(databaseUrl);
    await getDb()
      .insert(searchHosts)
      .values([
        {
          host: iconHost,
          iconStatus: 'ready',
          iconContentType: 'image/png',
          iconOxyFileId: 'file-1',
        },
        { host: plainHost, iconStatus: 'pending' },
      ]);
  });

  afterAll(async () => {
    await getDb().delete(searchDocuments).where(inArray(searchDocuments.id, ids));
    await getDb()
      .delete(searchHosts)
      .where(inArray(searchHosts.host, [iconHost, plainHost]));
    await closePostgres();
  });

  it.each([
    ['text in chunks, site icon ready', iconHost, { mainContent: null, chunked: text }],
    ['text stored, no icon', plainHost, { mainContent: 'Stored text', chunked: 'Stored text' }],
    ['no text at all', plainHost, { mainContent: null }],
    [
      'text stored without chunks, preview image',
      iconHost,
      { mainContent: 'Only stored', imageUrl: 'https://cdn.example/a.png' },
    ],
  ] as const)('answers exactly as the sequential read: %s', async (_name, host, values) => {
    const { id, url } = await insertDocument(host, values);
    const expected = JSON.stringify(await sequentialRead(id));
    expect(JSON.stringify(await findDocument(id))).toBe(expected);
    expect(JSON.stringify(await findDocumentByUrl(url))).toBe(expected);
  });

  it('carries the page text and the icon', async () => {
    const { id } = await insertDocument(iconHost, { mainContent: null, chunked: text });
    const document = await findDocument(id);
    expect(document?.content).toBe(text);
    expect(document?.faviconUrl).toContain(iconHost);
  });

  it('answers undefined for an unknown document, as before', async () => {
    const unknown = crypto.randomUUID();
    expect(await findDocument(unknown)).toBeUndefined();
    expect(await sequentialRead(unknown)).toBeUndefined();
  });
});
