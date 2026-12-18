/**
 * When an article was published, by whom, and what it is called — read from
 * what the page states about itself, never guessed from when Clarity happened
 * to crawl it.
 *
 * Sources, strongest first: the page's JSON-LD (`datePublished`, `publisher`),
 * then its meta tags, and for the date alone, a date written into the URL path
 * (`/2026/09/25/`, `/2026/sep/25/`). A crawl time is not a publication time: a
 * 2023 article crawled today must not read as "10 minutes ago".
 */

import { asRecord } from '../lib/json-record.js';
import { flattenNodes, typesOf } from './jobs/extract.js';

export interface ArticleMetadata {
  publishedAt?: Date;
  modifiedAt?: Date;
  publisher?: string;
  /** `headline`, or the `name` of a node that is the page's subject. */
  title?: string;
  description?: string;
  /** `image` (a URL, an ImageObject or a list of either) or `thumbnailUrl`, as written. */
  image?: string;
  /** The subject's `author`: names, or Person/Organization nodes with a name. */
  authors?: Author[];
}

export interface Author {
  name: string;
  url?: string;
}

/**
 * Bylines as a card shows them: trimmed, without a leading "By", at most five,
 * each name once. A value that is itself a URL (OpenGraph's `article:author`
 * is often a profile link) is no name.
 */
export function cleanAuthors(authors: readonly Author[]): Author[] {
  const seen = new Set<string>();
  const out: Author[] = [];
  for (const author of authors) {
    const name = author.name
      .replace(/\s+/g, ' ')
      .replace(/^by\s+/i, '')
      .trim()
      .slice(0, 200);
    if (!name || /^https?:\/\//i.test(name) || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const url =
      author.url && /^https?:\/\//i.test(author.url) ? author.url.slice(0, 2_000) : undefined;
    out.push(url ? { name, url } : { name });
    if (out.length === 5) break;
  }
  return out;
}

function authorsOf(value: unknown): Author[] {
  return (Array.isArray(value) ? value : [value]).flatMap((item): Author[] => {
    if (typeof item === 'string') return [{ name: item }];
    const record = asRecord(item);
    if (typeof record?.name !== 'string') return [];
    return [{ name: record.name, url: typeof record.url === 'string' ? record.url : undefined }];
  });
}

/** Earliest and latest dates a publication date may plausibly carry. */
const EARLIEST = Date.UTC(1990, 0, 1);
const FUTURE_SLACK_MS = 2 * 24 * 60 * 60 * 1000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A time that a publication date may plausibly carry. */
function plausibleTime(time: number, now: number): boolean {
  return Number.isFinite(time) && time >= EARLIEST && time <= now + FUTURE_SLACK_MS;
}

/** A timestamp only if it is a real, plausible date. */
export function plausibleDate(value: unknown, now = Date.now()): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value.trim())) return undefined;
  const date = new Date(value.trim());
  return plausibleTime(date.getTime(), now) ? date : undefined;
}

function isArticle(node: Record<string, unknown>): boolean {
  return typesOf(node).some((type) => /article|posting|report|blog/.test(type));
}

/** Nodes whose `name` is what the page is about, not the site or a breadcrumb. */
function isSubject(node: Record<string, unknown>): boolean {
  return typesOf(node).some((type) =>
    /article|posting|report|blog|product|video|event|recipe|creativework|webpage|movie|book|episode/.test(
      type,
    ),
  );
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : undefined;
}

// An @id identifies a graph node, not an image URL. Resolve a single
// explicit reference only, never walk cycles or pick an unrelated logo.
function imageOf(value: unknown, images: ReadonlyMap<string, string>): string | undefined {
  for (const item of Array.isArray(value) ? value : [value]) {
    const node = asRecord(item);
    const ref = typeof item === 'string' ? item : node?.['@id'];
    for (const url of [
      node?.contentUrl,
      node?.url,
      typeof ref === 'string' ? images.get(ref) : undefined,
      item,
    ]) {
      if (typeof url !== 'string') continue;
      const clean = url.trim();
      if (clean && !clean.startsWith('#') && !/^(?!https?:)[a-z][a-z0-9+.-]*:/i.test(clean))
        return clean;
    }
  }
  return undefined;
}

function nameOf(value: unknown): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  const name = typeof first === 'string' ? first : asRecord(first)?.name;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : undefined;
}

/** What the page's structured data says about the article. */
export function metadataFromStructuredData(
  structuredData: unknown,
  now = Date.now(),
): ArticleMetadata {
  const all = flattenNodes(Array.isArray(structuredData) ? structuredData : [structuredData]);
  const candidates = [...all.filter(isArticle), ...all.filter((node) => !isArticle(node))];
  const images = new Map<string, string>();
  for (const node of all) {
    const id = node['@id'];
    if (typeof id !== 'string' || !typesOf(node).includes('imageobject')) continue;
    const url = imageOf([node.contentUrl, node.url], images);
    if (url) images.set(id, url);
  }
  const metadata: ArticleMetadata = {};
  for (const node of candidates) {
    metadata.publishedAt ??=
      plausibleDate(node.datePublished, now) ?? plausibleDate(node.dateCreated, now);
    metadata.modifiedAt ??= plausibleDate(node.dateModified, now);
    metadata.publisher ??= nameOf(node.publisher) ?? nameOf(node.sourceOrganization);
    metadata.title ??=
      text(node.headline, 500) ?? (isSubject(node) ? text(node.name, 500) : undefined);
    // A job posting's description is the whole listing, not a summary of the page.
    if (!metadata.authors?.length && isSubject(node)) {
      const authors = cleanAuthors(authorsOf(node.author));
      if (authors.length) metadata.authors = authors;
    }
    if (isSubject(node) && !typesOf(node).includes('jobposting')) {
      metadata.description ??= text(node.description, 1_000);
      metadata.image ??=
        imageOf(node.image, images) ??
        imageOf(node.primaryImageOfPage, images) ??
        imageOf(node.thumbnailUrl, images);
    }
  }
  return metadata;
}

/** A date written into the URL path, if it carries a full year/month/day. */
export function dateFromUrl(url: string, now = Date.now()): Date | undefined {
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return undefined;
  }
  const match = path.match(/\/((?:19|20)\d{2})[/-](\d{1,2}|[a-z]{3})[/-](\d{1,2})(?:[/-]|$)/);
  if (!match) return undefined;
  const month = /^\d+$/.test(match[2]) ? Number(match[2]) : MONTHS.indexOf(match[2]) + 1;
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = new Date(Date.UTC(Number(match[1]), month - 1, day));
  if (date.getUTCDate() !== day) return undefined;
  return plausibleTime(date.getTime(), now) ? date : undefined;
}
