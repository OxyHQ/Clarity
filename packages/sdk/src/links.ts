/**
 * Links in text, found the way X finds them, for every Oxy app: a full URL (`https://…`), a `www.` host, and a bare
 * domain (`mention.org`, `go.dev/doc`) whose last label is a real top-level domain from IANA's root zone, never
 * "anything with a dot". Pure and synchronous, so a server can run it at write time and an app on every keystroke.
 *
 * What it leaves alone: an email (`someone@mention.org`), a fediverse handle (`@alice@mastodon.social`), a file name
 * whose extension is no TLD (`Node.js`, `index.html`), an abbreviation (`e.g.`), and the sentence's punctuation after a
 * link (`see mention.org.` links `mention.org`).
 *
 * Two ways in. {@link findLinks} answers for a whole text. {@link linkPatternSource} hands the same pattern to a caller
 * that scans for its own entities too (Mention's mentions, hashtags and cashtags) in ONE alternation, so precedence is
 * decided once: it reads a match back with {@link linkFromMatch}.
 *
 * The Bloom package (`packages/sdk/bloom`, module `ClarityLinks`) is the same logic for Bloom apps, over the same
 * generated TLD list; `tests/links-bloom.test.ts` holds the two lists equal.
 */

import { LINK_TLDS } from './linkTlds.generated.js';

/** Options for {@link linkPatternSource} and {@link findLinks}. */
export interface LinkPatternOptions {
  /**
   * Where a link stops: at whitespace (`'whitespace'`, the default, for plain text), or at whitespace or `<`
   * (`'html'`, for text being rendered into HTML, where a following tag would otherwise be swallowed into the href).
   */
  terminator?: 'whitespace' | 'html';
  /**
   * Whether links written without a scheme count: `www.example.com` and bare domains. Default `true`. Off for a caller
   * that counts links as a spam signal or fetches them as citations, which needs a thing that is certainly a link.
   */
  schemeless?: boolean;
}

/** A link found in a text. */
export interface TextLink {
  /** Index of the link's first character. */
  start: number;
  /** Index one past its last character (the trailing punctuation is not the link's). */
  end: number;
  /** The link as written, trailing punctuation trimmed. */
  url: string;
  /** The address to open or fetch: {@link url} with `https://` when it had no scheme. */
  href: string;
  /** How to show it, X's way: no scheme, no `www.`, cut with `…` ({@link displayUrl}). */
  display: string;
}

/** The named groups a {@link linkPatternSource} match carries. */
export const LINK_GROUPS = {
  /** A link that starts where the match starts: `https?://…` or `www.…`. */
  url: 'linkUrl',
  /** The character before a bare domain, consumed so the pattern needs no lookbehind. */
  boundary: 'linkBoundary',
  /** A bare domain and its path. */
  domain: 'linkDomain',
} as const;

const TLDS = new Set(LINK_TLDS.split(' '));

/** Whether `label` is a top-level domain of the root zone (any case). */
export function isLinkTld(label: string): boolean {
  return TLDS.has(label.toLowerCase());
}

/**
 * One label of a host: letters, digits and inner hyphens, at most 63 characters, never starting or ending with `-`.
 */
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';

/**
 * What may NOT stand right before a bare domain: an ASCII letter or digit, `_`, or a character that joins it to what
 * precedes (`@` of an email or a handle, `.`, `-`, `/`, `:` of a URL, `#`, `$`, `%`, `&`, `+`, `=`, `~`, `\`). Any other
 * character opens one, a letter of another script included: Chinese and Japanese put no space before a link
 * (`访问mention.org`), and a host is ASCII. The Bloom package reads the same set.
 */
const BOUNDARY = '[^A-Za-z0-9_@.\\-/:#$%&+=~\\\\]';

/**
 * The link pattern's source, for a caller assembling its own alternation (flags `gu`). A match carries the groups of
 * {@link LINK_GROUPS}; read it with {@link linkFromMatch}.
 *
 * The bare domain's last label is matched as any run of letters and checked against the TLD list afterwards
 * ({@link linkFromMatch}): a pattern of 1,300 alternatives would cost every scan, and the check is a set lookup. It must
 * be followed by none of `[A-Za-z0-9@_-]`, which keeps the pattern off an email's local part (`a.b@x.com`) and off the
 * middle of a word.
 */
export function linkPatternSource(options: LinkPatternOptions = {}): string {
  const { terminator = 'whitespace', schemeless = true } = options;
  const stop = terminator === 'html' ? '[^\\s<]' : '[^\\s]';
  // The scheme and `www.` in any case (`HTTPS://`, `WWW.`), as X links them; the pattern has no `i` flag, so the
  // caller's own alternatives keep their case.
  const scheme = `[Hh][Tt][Tt][Pp][Ss]?:\\/\\/${stop}+`;
  if (!schemeless) return `(?<${LINK_GROUPS.url}>${scheme})`;
  // Never a `www.` host: that is the alternative before, which takes any host (`www.httpbin.test`) where the match
  // starts, and a bare domain starting one character earlier, at its boundary, must not take it first.
  const domain = `(?![Ww]{3}\\.)(?:${LABEL}\\.)+[A-Za-z]{2,63}(?![A-Za-z0-9@_-])(?:[/?#]${stop}*)?`;
  return (
    `(?<${LINK_GROUPS.url}>${scheme}|[Ww]{3}\\.${stop}+)` +
    `|(?<${LINK_GROUPS.boundary}>^|${BOUNDARY})(?<${LINK_GROUPS.domain}>${domain})`
  );
}

/**
 * A {@link linkPatternSource} match read back: the link as matched (trailing punctuation still on it, see
 * {@link trimUrlTrailingPunctuation}) and where it starts within the match (past the boundary character). `null`
 * when the match is not a link: a bare domain whose last label is no TLD, after trying the shorter host its labels
 * allow (`see mention.org.Thanks` links `mention.org`).
 */
export function linkFromMatch(
  groups: Record<string, string | undefined>,
): { value: string; offset: number } | null {
  const url = groups[LINK_GROUPS.url];
  if (url !== undefined) return { value: url, offset: 0 };
  const domain = groups[LINK_GROUPS.domain];
  if (domain === undefined) return null;
  const offset = (groups[LINK_GROUPS.boundary] ?? '').length;
  const pathAt = domain.search(/[/?#]/);
  const host = pathAt === -1 ? domain : domain.slice(0, pathAt);
  const labels = host.split('.');
  if (isLinkTld(labels[labels.length - 1])) return { value: domain, offset };
  // A path belongs to the host as written; a shorter host would hand it to the wrong one.
  if (pathAt !== -1) return null;
  for (let count = labels.length - 1; count >= 2; count -= 1) {
    if (isLinkTld(labels[count - 1])) return { value: labels.slice(0, count).join('.'), offset };
  }
  return null;
}

const patterns = new Map<string, RegExp>();

/** The compiled pattern for an option set, kept: `matchAll` copies it, so a shared instance carries no state. */
function compiled(options: LinkPatternOptions): RegExp {
  const key = `${options.terminator ?? 'whitespace'}|${options.schemeless ?? true}`;
  let pattern = patterns.get(key);
  if (!pattern) {
    pattern = new RegExp(linkPatternSource(options), 'gu');
    patterns.set(key, pattern);
  }
  return pattern;
}

/** Every link in `text`, in reading order, trailing punctuation trimmed; a match no URL parser accepts is left out. */
export function findLinks(text: string, options: LinkPatternOptions = {}): TextLink[] {
  if (!text) return [];
  const links: TextLink[] = [];
  for (const match of text.matchAll(compiled(options))) {
    const found = linkFromMatch(match.groups ?? {});
    if (!found) continue;
    const { url } = trimUrlTrailingPunctuation(found.value);
    if (!url) continue;
    const href = toOpenableUrl(url);
    try {
      new URL(href);
    } catch {
      continue;
    }
    const start = (match.index ?? 0) + found.offset;
    links.push({ start, end: start + url.length, url, href, display: displayUrl(url) });
  }
  return links;
}

/**
 * Sentence punctuation that is almost never part of a URL. A link runs to the next whitespace, because a URL may end
 * in most characters; what belongs to the sentence instead is decided here.
 */
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', '"', "'", '’', '”', '»']);

/**
 * Closing brackets, trimmed only when unbalanced: `…/Foo_(disambiguation)` and `http://[::1]` end in one, and so does
 * the prose in `(see https://x.com)`.
 */
const BALANCED_BRACKETS: ReadonlyMap<string, string> = new Map([
  [')', '('],
  [']', '['],
]);

function countChar(text: string, char: string): number {
  let total = 0;
  for (const candidate of text) if (candidate === char) total += 1;
  return total;
}

/**
 * Split a matched link into the link and the prose punctuation trailing it, so `see https://x.com.` links
 * `https://x.com` and leaves the full stop as text.
 */
export function trimUrlTrailingPunctuation(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const char = raw[end - 1];
    const opener = BALANCED_BRACKETS.get(char);
    if (opener !== undefined) {
      const head = raw.slice(0, end);
      if (countChar(head, char) <= countChar(head, opener)) break;
    } else if (!TRAILING_PUNCTUATION.has(char)) {
      break;
    }
    end -= 1;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

/** A link with a scheme, so it can be opened or fetched: one written without (`www.…`, `mention.org`) gets `https://`. */
export function toOpenableUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** The longest a {@link displayUrl} is, its `…` included. */
export const DISPLAY_URL_LENGTH = 28;

/**
 * A link as X shows it: no scheme, no leading `www.`, no lone trailing `/`, and cut to {@link DISPLAY_URL_LENGTH}
 * characters with `…` when longer (`https://www.example.com/a/very/long/path` reads `example.com/a/very/long/pa…`).
 * The link still opens its whole address; only its text is short.
 */
export function displayUrl(url: string, max: number = DISPLAY_URL_LENGTH): string {
  let shown = url.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  const slash = shown.indexOf('/');
  if (slash !== -1 && slash === shown.length - 1) shown = shown.slice(0, -1);
  const chars = Array.from(shown);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : shown;
}
