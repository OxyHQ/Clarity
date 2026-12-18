import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

import {
  type Author,
  cleanAuthors,
  dateFromUrl,
  metadataFromStructuredData,
  plausibleDate,
} from './article-metadata.js';
import { flattenNodes, typesOf } from './jobs/extract.js';
import { storableUrl } from './query-primitives.js';

export interface FieldEvidence {
  source: string;
  selector?: string;
  extractedAt: string;
}

export interface ExtractedDocument {
  title?: string;
  description?: string;
  mainContent?: string;
  language?: string;
  canonicalUrl?: string;
  imageUrl?: string;
  faviconUrl?: string;
  publishedAt?: Date;
  modifiedAt?: Date;
  publisher?: string;
  /** Bylines: JSON-LD `author`, else OpenGraph `article:author`, else `<meta name="author">`. */
  authors: Author[];
  /** The page's own oEmbed endpoint (`<link rel="alternate" type="application/json+oembed">`). */
  oembedUrl?: string;
  documentType:
    | 'page'
    | 'article'
    | 'news'
    | 'job'
    | 'product'
    | 'video'
    | 'event'
    | 'recipe'
    | 'profile'
    | 'documentation'
    | 'other';
  structuredData: unknown[];
  evidence: Record<string, FieldEvidence>;
  noindex: boolean;
  nofollow: boolean;
}

type Document = ReturnType<typeof parseHTML>['document'];

/** A field's value and where it was read. */
interface Found {
  value: string;
  evidence: Omit<FieldEvidence, 'extractedAt'>;
}

/**
 * Where a card's text and image come from, strongest first. What a page
 * declares for sharing — OpenGraph, then its Twitter card, then its JSON-LD —
 * outranks its bare `<title>`, meta description or what Readability infers from
 * the body; an oEmbed answer (search/oembed.ts) slots in between the two, so
 * it only replaces those weaker sources (see {@link isDeclared}).
 */
const TITLE_META = ['og:title', 'twitter:title'];
const DESCRIPTION_META = ['og:description', 'twitter:description'];
const IMAGE_META = [
  'og:image',
  'og:image:url',
  'og:image:secure_url',
  'twitter:image',
  'twitter:image:src',
];
const DECLARED_SELECTORS = new Set(
  [...TITLE_META, ...DESCRIPTION_META, ...IMAGE_META].flatMap((key) => [
    `meta[property="${key}"]`,
    `meta[name="${key}"]`,
  ]),
);

/** Whether a field came from what the page declares for sharing (OpenGraph, Twitter card, JSON-LD). */
export function isDeclared(evidence: FieldEvidence | undefined): boolean {
  if (!evidence) return false;
  if (evidence.source === 'json_ld' || evidence.source === 'oembed') return true;
  return evidence.source === 'html' && DECLARED_SELECTORS.has(evidence.selector ?? '');
}

// Pleroma serves a script-only shell with a public instance response in
// its initial data. It appears on unrelated routes too. Only the matching
// origin's home page can use it, never a post or a profile.
function instanceMetadata(document: Document, finalUrl: string) {
  try {
    const page = new URL(finalUrl);
    if (page.pathname !== '/' || page.search || page.hash) return;
    const selector = 'script#initial-results[type="application/json"]';
    const initial = document.querySelector(selector)?.textContent;
    if (!initial || initial.length > 256 * 1024) return;
    const encoded = JSON.parse(initial)?.['/api/v1/instance'];
    if (typeof encoded !== 'string' || encoded.length > 64 * 1024) return;
    const instance = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (typeof instance?.uri !== 'string') return;
    const uri = new URL(instance.uri);
    if (uri.origin !== page.origin || uri.username || uri.password) return;
    function field(value: unknown): Found | undefined {
      const text = typeof value === 'string' ? clean(value) : undefined;
      return text ? { value: text, evidence: { source: 'html', selector } } : undefined;
    }
    const title = field(instance.title);
    if (!title) return;
    const thumbnail =
      typeof instance.thumbnail === 'string' ? absolute(instance.thumbnail, finalUrl) : undefined;
    return {
      title,
      description: field(instance.short_description) ?? field(instance.description),
      image: field(thumbnail),
    };
  } catch {
    // Invalid embedded data must not prevent normal page extraction.
    return;
  }
}

export function extractDocument(html: string, finalUrl: string): ExtractedDocument {
  const { document } = parseHTML(parseable(html));
  const extractedAt = new Date().toISOString();
  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .flatMap((element) => {
      try {
        const parsed: unknown = JSON.parse(element.textContent || 'null');
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [];
      }
    })
    .filter((value) => value !== null);
  // Everything the head states is read before Readability, which rewrites the
  // document it is given.
  const fromJsonLd = metadataFromStructuredData(jsonLd);
  const meta = indexMeta(document);
  const publishedAt =
    fromJsonLd.publishedAt ??
    plausibleDate(meta.first(['article:published_time'])?.value) ??
    plausibleDate(meta.first(['datepublished'])?.value) ??
    plausibleDate(meta.first(['date'])?.value) ??
    dateFromUrl(finalUrl);
  const modifiedAt =
    fromJsonLd.modifiedAt ?? plausibleDate(meta.first(['article:modified_time'])?.value);
  const publisher = fromJsonLd.publisher ?? meta.first(['og:site_name'])?.value.slice(0, 200);
  const authors = fromJsonLd.authors?.length
    ? fromJsonLd.authors
    : cleanAuthors(meta.all(['article:author', 'author']).map(({ value }) => ({ name: value })));
  const instance = html.includes('initial-results')
    ? instanceMetadata(document, finalUrl)
    : undefined;
  const declaredTitle = meta.first(TITLE_META) ?? jsonLdField(fromJsonLd.title) ?? instance?.title;
  const declaredDescription = meta.first(DESCRIPTION_META) ?? jsonLdField(fromJsonLd.description);
  const imageFound =
    meta.first(IMAGE_META, finalUrl) ??
    jsonLdField(absolute(fromJsonLd.image, finalUrl)) ??
    meta.first(['image', 'thumbnailurl'], finalUrl) ??
    instance?.image ??
    articleImage(document, finalUrl);
  const titleElement = clean(document.querySelector('title')?.textContent);
  const metaDescription = meta.first(['description']) ?? instance?.description;
  const heading = declaredTitle || titleElement ? undefined : articleText(document, 'h1', 1);
  const summary =
    declaredDescription || metaDescription ? undefined : articleText(document, 'p', 40);
  const canonicalUrl = trustedCanonical(
    absolute(content(document, 'link[rel="canonical"]', 'href'), finalUrl),
    meta.first(['og:url'], finalUrl)?.value,
    finalUrl,
  );
  const imageUrl = imageFound?.value;
  const faviconUrl = absolute(content(document, 'link[rel~="icon"]', 'href'), finalUrl);
  const oembedUrl = absolute(
    content(document, 'link[rel~="alternate"][type="application/json+oembed"]', 'href') ??
      content(document, 'link[rel~="alternate"][type="text/json+oembed"]', 'href'),
    finalUrl,
  );
  const language = document.documentElement.getAttribute('lang') || undefined;
  const robots = meta.all(['robots', 'googlebot']).flatMap(({ value }) =>
    value
      .toLowerCase()
      .split(',')
      .map((item) => item.trim()),
  );
  const readable = readableContent(document);
  const title: Found | undefined =
    declaredTitle ??
    (readable?.title
      ? { value: readable.title, evidence: { source: 'readability' } }
      : undefined) ??
    (titleElement
      ? { value: titleElement, evidence: { source: 'html', selector: 'title' } }
      : heading);
  const description: Found | undefined =
    declaredDescription ??
    metaDescription ??
    (readable?.excerpt
      ? { value: readable.excerpt, evidence: { source: 'readability' } }
      : summary);
  const stamp = (found: Found | undefined) =>
    found ? { ...found.evidence, extractedAt } : undefined;
  return {
    title: title?.value,
    description: description?.value,
    mainContent:
      readable?.textContent?.trim() ||
      document.body?.textContent?.replace(/\s+/g, ' ').trim() ||
      undefined,
    language,
    canonicalUrl,
    imageUrl,
    faviconUrl,
    publishedAt,
    modifiedAt,
    publisher,
    authors,
    oembedUrl,
    documentType: classify(jsonLd),
    structuredData: jsonLd,
    evidence: Object.fromEntries(
      Object.entries({
        title: stamp(title),
        description: stamp(description),
        imageUrl: imageUrl ? stamp(imageFound) : undefined,
        canonicalUrl: canonicalUrl
          ? { source: 'html', selector: 'link[rel="canonical"]', extractedAt }
          : undefined,
      }).filter((entry): entry is [string, FieldEvidence] => entry[1] !== undefined),
    ),
    noindex: robots.includes('noindex'),
    nofollow: robots.includes('nofollow'),
  };
}

/**
 * The icon a page declares (`<link rel~="icon">`), absolute, read from its
 * `<head>` alone. The same answer as {@link extractDocument}'s `faviconUrl`
 * without parsing the body or running Readability over it, which is all the
 * favicon refresh needs from a home page.
 */
export function declaredIconUrl(html: string, finalUrl: string): string | undefined {
  const headEnd = html.search(/<\/head\s*>/i);
  const { document } = parseHTML(parseable(headEnd === -1 ? html : html.slice(0, headEnd)));
  return absolute(content(document, 'link[rel~="icon"]', 'href'), finalUrl);
}

/**
 * The markup as linkedom can parse it into a document. linkedom builds no
 * `<html>` root unless the markup starts with one (or a doctype): a page that
 * opens with whitespace, a BOM or a bare `<head>` came back with a null
 * `documentElement`, which crashed extraction and failed thousands of
 * fetchable pages a week. Whatever precedes the root that is not a comment or
 * an XML prolog is not part of the page, so the markup is cut to the root or,
 * without one, wrapped in one.
 */
function parseable(html: string): string {
  let start = 0;
  for (;;) {
    while (start < html.length && (/\s/.test(html[start]) || html[start] === '\uFEFF')) start += 1;
    const close = html.startsWith('<!--', start) ? '-->' : html.startsWith('<?', start) ? '?>' : '';
    if (!close) break;
    const end = html.indexOf(close, start);
    if (end === -1) break;
    start = end + close.length;
  }
  return /^(?:<!doctype\s|<html[\s>])/i.test(html.slice(start, start + 15))
    ? html.slice(start)
    : `<!DOCTYPE html><html>${html}</html>`;
}

/**
 * The page's readable text, title and excerpt, or `undefined` when Readability
 * cannot read it. Readability throws on some real-world markup (an orphaned top
 * candidate, a node without a parent); that costs the page its body text, never
 * the title, description and image its head declares.
 */
function readableContent(document: Document) {
  try {
    return new Readability(document).parse();
  } catch {
    return null;
  }
}

/**
 * The declared canonical URL, when it names this page. A `<link rel=canonical>`
 * decides which document a fetch is stored as, so a wrong one merges unrelated
 * pages into one card: YouTube's degraded pages declare
 * `https://www.youtube.com/undefined` for every video, and a misconfigured site
 * names its home page for every article. It is accepted when it keeps the
 * fetched URL's path (dropping tracking parameters, `www.`/`m.` or a trailing
 * slash) or when the page's `og:url` states the same URL.
 */
function trustedCanonical(
  declared: string | undefined,
  ogUrl: string | undefined,
  finalUrl: string,
): string | undefined {
  if (!declared) return undefined;
  if (declared === ogUrl) return declared;
  const a = new URL(declared);
  const b = new URL(finalUrl);
  const host = (url: URL) => url.hostname.replace(/^(?:www|m)\./, '');
  const path = (url: URL) => url.pathname.replace(/\/+$/, '');
  return host(a) === host(b) && path(a) === path(b) ? declared : undefined;
}

// A single traversal retains repeated declarations in page order. Publishers
// interchange name and property, and sometimes put an empty template first.
function indexMeta(document: Document) {
  const values = new Map<string, Found[]>();
  for (const element of document.querySelectorAll('meta[content]')) {
    const value = clean(element.getAttribute('content'));
    if (!value || /^(?:null|undefined|\[object Object\])$/i.test(value)) continue;
    for (const attribute of ['name', 'property', 'itemprop']) {
      const key = element.getAttribute(attribute)?.trim().toLowerCase();
      if (
        !key ||
        (attribute === 'itemprop' &&
          !['image', 'thumbnailurl', 'description', 'datepublished'].includes(key))
      )
        continue;
      const entries = values.get(key) ?? [];
      entries.push({
        value,
        evidence: { source: 'html', selector: `meta[${attribute}="${key}"]` },
      });
      values.set(key, entries);
    }
  }
  function first(keys: readonly string[], base?: string): Found | undefined {
    for (const key of keys) {
      for (const found of values.get(key) ?? []) {
        if (!base) return found;
        const value = absolute(found.value, base);
        if (value) return { ...found, value };
      }
    }
    return undefined;
  }
  return { first, all: (keys: readonly string[]) => keys.flatMap((key) => values.get(key) ?? []) };
}

const HIDDEN = 'nav, footer, aside, [hidden], [aria-hidden="true"]';

function articleText(document: Document, tag: 'h1' | 'p', minimum: number): Found | undefined {
  const selector = `article ${tag}, main ${tag}, [role="main"] ${tag}`;
  for (const element of document.querySelectorAll(selector)) {
    if (element.closest(HIDDEN)) continue;
    const value = clean(element.textContent);
    if (value && value.length >= minimum)
      return { value: value.slice(0, 500), evidence: { source: 'html', selector } };
  }
  return undefined;
}

// Many publishers leave a transparent placeholder in src. Prefer a
// declared medium-sized rendition to downloading the largest original.
function responsiveImage(
  image: NonNullable<ReturnType<Document['querySelector']>>,
  base: string,
): string | undefined {
  const sources = image.closest('picture')?.querySelectorAll('source') ?? [];
  for (const element of [image, ...sources]) {
    const set =
      element.getAttribute('data-srcset') ||
      element.getAttribute('srcset') ||
      element.getAttribute('imagesrcset');
    if (!set || set.length > 8192 || /data:/i.test(set)) continue;
    let best: { url: string; width: number } | undefined;
    let density: { url: string; scale: number } | undefined;
    for (const candidate of set.split(',')) {
      // Density sets describe the same slot. Prefer 1x over downloading
      // the retina variant; don't mistake an undescribed URL for a width.
      const scaled = /^(\S+)\s+(\d+(?:\.\d+)?)x$/.exec(candidate.trim());
      if (scaled) {
        const scale = Number(scaled[2]);
        const url = absolute(scaled[1], base);
        if (url && scale >= 1 && scale <= 8 && (!density || scale < density.scale))
          density = { url, scale };
        continue;
      }
      const match = /^(\S+)\s+(\d{2,5})w$/.exec(candidate.trim());
      if (!match) continue;
      const width = Number(match[2]);
      const url = absolute(match[1], base);
      if (!url || width < 240) continue;
      if (!best || (best.width < 640 ? width > best.width : width >= 640 && width < best.width))
        best = { url, width };
    }
    if (best) return best.url;
    if (density) return density.url;
  }
  return undefined;
}

function imageSource(
  image: NonNullable<ReturnType<Document['querySelector']>>,
  base: string,
): string | undefined {
  return (
    absolute(image.getAttribute('data-src') ?? undefined, base) ??
    absolute(image.getAttribute('data-lazy-src') ?? undefined, base) ??
    absolute(image.getAttribute('data-original') ?? undefined, base) ??
    responsiveImage(image, base) ??
    absolute(image.getAttribute('src') ?? undefined, base)
  );
}

function articleImage(document: Document, base: string): Found | undefined {
  for (const link of [
    'link[rel~="image_src"]',
    'head link[itemprop="image"]',
    'head link[itemprop="thumbnailUrl"]',
    'head link[rel~="preload"][as="image"][fetchpriority="high"]',
  ]) {
    for (const element of document.querySelectorAll(link)) {
      // A responsive preload can omit href entirely. Prefer its card-sized
      // rendition over the full-resolution fallback, just as for <picture>.
      const declared =
        responsiveImage(element, base) ?? absolute(element.getAttribute('href') ?? undefined, base);
      if (declared) return { value: declared, evidence: { source: 'html', selector: link } };
    }
  }
  const selector =
    ':is(article, main, [role="main"]) :is(img[fetchpriority="high"], figure img, picture img, img[itemprop="image"])';
  for (const image of document.querySelectorAll(selector)) {
    if (
      image.closest(HIDDEN) ||
      ['width', 'height'].some((key) => {
        const size = image.getAttribute(key);
        return size && Number.parseInt(size, 10) < 80;
      })
    )
      continue;
    const value = imageSource(image, base);
    if (value) return { value, evidence: { source: 'html', selector } };
  }
  const poster = 'article video[poster], :is(main, [role="main"]) figure video[poster]';
  for (const video of document.querySelectorAll(poster)) {
    if (video.closest(HIDDEN)) continue;
    const value = absolute(video.getAttribute('poster') ?? undefined, base);
    if (value) return { value, evidence: { source: 'html', selector: poster } };
  }
  // Plain article illustrations (including lazy-loaded blog covers)
  // sometimes have no figure, social metadata or structured data.
  const large = 'article img[width][height], [itemprop="articleBody"] img[width][height]';
  for (const image of document.querySelectorAll(large)) {
    if (image.closest(HIDDEN) || image.closest('header, [role="banner"], [role="navigation"]'))
      continue;
    const width = Number(image.getAttribute('width'));
    const height = Number(image.getAttribute('height'));
    if (!(width >= 320 && height >= 180 && width <= 3 * height && height <= 3 * width)) continue;
    const value = imageSource(image, base);
    if (value) return { value, evidence: { source: 'html', selector: large } };
  }
  return undefined;
}

function jsonLdField(value: string | undefined): Found | undefined {
  return value ? { value, evidence: { source: 'json_ld' } } : undefined;
}

function clean(value: string | null | undefined): string | undefined {
  return value?.replace(/\s+/g, ' ').trim() || undefined;
}

function content(document: Document, selector: string, attribute: string): string | undefined {
  return document.querySelector(selector)?.getAttribute(attribute)?.trim() || undefined;
}

/** A page's own URL reference, absolute, or `undefined` when unusable or too long to store. */
function absolute(value: string | undefined, base: string): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value, base);
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      !value.trim() ||
      value.startsWith('#')
    )
      return undefined;
    const url = parsed.toString();
    return storableUrl(url) ? url : undefined;
  } catch {
    return undefined;
  }
}

function classify(values: unknown[]): ExtractedDocument['documentType'] {
  // The article and its cover can be siblings under @graph. Use the same
  // bounded traversal as metadata extraction, including the job guard.
  const types = flattenNodes(values).flatMap(typesOf);
  if (types.includes('jobposting')) return 'job';
  if (types.some((type) => type.includes('newsarticle'))) return 'news';
  if (types.includes('techarticle')) return 'documentation';
  if (types.some((type) => type.includes('article'))) return 'article';
  if (types.some((type) => type.includes('product'))) return 'product';
  if (types.some((type) => type.includes('video'))) return 'video';
  if (types.some((type) => type.includes('event'))) return 'event';
  if (types.some((type) => type.includes('recipe'))) return 'recipe';
  if (types.some((type) => type.includes('person') || type.includes('profile'))) return 'profile';
  if (types.some((type) => type.includes('api'))) return 'documentation';
  return 'page';
}
