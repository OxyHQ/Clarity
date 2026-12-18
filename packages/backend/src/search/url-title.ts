/**
 * A card for a link Clarity could not read at all: a title written from the
 * URL's own words and the site's name.
 *
 * Many publishers put the headline in the path
 * (`/grfd-crews-fight-house-fire-on-temple-street-in-grand-rapids/69-ca53…`).
 * The last path segment that reads as words becomes the title, in sentence
 * case; ids, hashes, dates and numbers are skipped, and a URL with no such
 * segment gets no title rather than a meaningless one. The document is never
 * stored. Clarity marks the title's source as `url` so clients can replace
 * it with the publisher's metadata after a successful read.
 */
import { createHash } from 'node:crypto';

import { resourceUrl } from './resource-url.js';
import { hostOf } from './site-icons.js';

const EXTENSION = /\.(?:s?html?|php|aspx?|jsp|cfm)$/i;
/** Segments that name a section or a format, not the page. */
const GENERIC = new Set([
  'article',
  'articles',
  'amp',
  'index',
  'news',
  'story',
  'stories',
  'post',
  'posts',
  'p',
  'blog',
  'video',
  'videos',
  'watch',
  'content',
  'view',
  'item',
  'page',
  'detail',
  'details',
]);

/** A token that is an id, a hash or a number rather than a word. */
function isOpaque(token: string): boolean {
  if (/^\d[\d.]*$/.test(token)) return true;
  if (/^[0-9a-f]{6,}$/i.test(token) && /\d/.test(token)) return true;
  const digits = token.replace(/\D/g, '').length;
  return digits > 0 && digits / token.length > 0.3;
}

/** The words a path segment spells, or `undefined` when it spells none. */
function words(segment: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return undefined;
  }
  const tokens = decoded
    .replace(EXTENSION, '')
    .split(/[-_+\s]+/)
    .filter(Boolean);
  if (tokens.length < 2 || tokens.filter(isOpaque).length > tokens.length / 2) return undefined;
  // An id is often appended to the headline (`…-community-centre-9.7407278`).
  while (tokens.length > 0 && isOpaque(tokens[tokens.length - 1])) tokens.pop();
  const kept = tokens.filter((token) => /\p{L}/u.test(token));
  if (kept.length < 2 || kept.join('').length < 8) return undefined;
  const text = kept.join(' ').toLowerCase();
  return `${text.charAt(0).toLocaleUpperCase()}${text.slice(1)}`.slice(0, 300);
}

// A known resource route can identify the kind of link even when its id
// spells no headline. Do not infer the author from a social status path
// (the handle can be replaced), a campaign name, or any page contents.
function routeTitle(url: URL): string | undefined {
  if (url.port || url.username || url.password) return undefined;
  // A wiki path is itself a page title, including single-word subjects
  // and named files. Keep the original spelling, never a query or subpath.
  if (url.pathname.startsWith('/wiki/')) {
    try {
      const title = decodeURIComponent(url.pathname.slice(6)).replaceAll('_', ' ').trim();
      if (
        /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,:()'’-]{2,139}$/u.test(title) &&
        /\p{L}{3}/u.test(title) &&
        !isOpaque(title) &&
        !title.includes('..')
      )
        return title;
    } catch {
      return undefined;
    }
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'x.com' || host === 'twitter.com') {
    const status =
      /^\/(?:[a-zA-Z0-9_]{1,15}|i\/web)\/status\/(\d{1,20})(?:\/(?:photo|video)\/\d+)?\/?$/.exec(
        url.pathname,
      );
    if (status) return 'X · Post #' + status[1];
  }
  if (url.hostname === 'nyti.ms' && /^\/[A-Za-z0-9]{6,10}$/.test(url.pathname))
    return 'The New York Times · nyti.ms' + url.pathname;
  if (url.hostname === 'nytimes.visitlink.me' && /^\/[A-Za-z0-9]{6,10}$/.test(url.pathname))
    return url.hostname + url.pathname;
  if (host === 'steady.page') {
    // The publication's slug identifies the about page, not its posts.
    const publication = /^\/[a-z]{2}\/([a-z0-9][a-z0-9-]{1,63})\/about\/?$/.exec(url.pathname);
    if (publication) return 'Steady · ' + publication[1];
  }
  if (host === 'chuffed.org') {
    const project =
      /^\/project\/(\d{1,16}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/i.exec(
        url.pathname,
      );
    if (project) {
      const id = project[1];
      return 'Chuffed · Fundraiser #' + (id.includes('-') ? id.slice(0, 8) + '…' : id);
    }
  }
  return undefined;
}

export function titleFromUrl(url: string): string | undefined {
  let path: string;
  try {
    const parsed = new URL(url);
    const route = routeTitle(parsed);
    if (route) return route;
    path = parsed.pathname;
  } catch {
    return undefined;
  }
  const segments = path
    .split('/')
    .filter((segment) => segment && !GENERIC.has(segment.toLowerCase()));
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const title = words(segments[index]);
    if (title) return title;
  }
  return undefined;
}

/**
 * A URL-only card for a visible link awaiting a fetch or a failed one.
 * Never a stored document. The actual operation state stays on the result.
 */
export function urlDocument(url: string, status: 'failed' | 'discovered' = 'failed') {
  const title = titleFromUrl(url);
  if (!title) return undefined;
  // Two links to one resource name one card, as a fetched document would.
  const canonicalUrl = resourceUrl(url);
  return {
    id: `url:${createHash('sha256').update(canonicalUrl).digest('hex').slice(0, 32)}`,
    canonicalUrl,
    requestedUrl: url,
    title,
    type: 'page' as const,
    status,
    publisher: hostOf(url)?.replace(/^www\./, ''),
    authors: [],
    evidence: { title: { source: 'url', extractedAt: new Date().toISOString() } },
  };
}
