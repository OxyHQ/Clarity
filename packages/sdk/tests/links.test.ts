import { describe, expect, it } from 'vitest';

import {
  displayUrl,
  findLinks,
  isLinkTld,
  linkFromMatch,
  linkPatternSource,
  toOpenableUrl,
  trimUrlTrailingPunctuation,
} from '../src/links.js';

const urls = (text: string, options = {}) => findLinks(text, options).map((link) => link.url);

describe('findLinks', () => {
  it('finds full URLs, www. hosts and bare domains', () => {
    expect(urls('see https://example.com/a?b=1 and www.example.org and mention.org')).toEqual([
      'https://example.com/a?b=1',
      'www.example.org',
      'mention.org',
    ]);
  });

  it('links a bare domain at the end of a sentence without its full stop', () => {
    const [link] = findLinks('…Ya disponible en mention.org.');
    expect(link).toEqual({
      start: 18,
      end: 29,
      url: 'mention.org',
      href: 'https://mention.org',
      display: 'mention.org',
    });
  });

  it('keeps a bare domain’s path, and multi-label hosts', () => {
    expect(urls('read go.dev/doc/install, news.bbc.co.uk and mention.org/@nate!')).toEqual([
      'go.dev/doc/install',
      'news.bbc.co.uk',
      'mention.org/@nate',
    ]);
  });

  it('finds a scheme and a www. host in any case, keeping the link as written', () => {
    const [link] = findLinks('See HTTPS://Example.com/Docs and WWW.MENTION.ORG');
    expect(link).toMatchObject({
      url: 'HTTPS://Example.com/Docs',
      href: 'HTTPS://Example.com/Docs',
      display: 'Example.com/Docs',
    });
    expect(urls('See HTTPS://Example.com/Docs and WWW.MENTION.ORG')).toEqual([
      'HTTPS://Example.com/Docs',
      'WWW.MENTION.ORG',
    ]);
    expect(urls('Http://x.co/a')).toEqual(['Http://x.co/a']);
  });

  it('takes any www. host, as before bare domains, whatever stands before it', () => {
    expect(urls('visit www.httpbin.test (www.example.internal)')).toEqual([
      'www.httpbin.test',
      'www.example.internal',
    ]);
  });

  it('only links a host whose last label is a real top-level domain', () => {
    expect(urls('Node.js index.html e.g. i.e. U.S.A. v1.2.3 3.14 file.tsx hello.notatld')).toEqual(
      [],
    );
    expect(urls('readme.md app.zip')).toEqual(['readme.md', 'app.zip']);
  });

  it('takes the host its labels allow when a sentence runs on after it', () => {
    expect(urls('see mention.org.Thanks')).toEqual(['mention.org']);
  });

  it('leaves emails and fediverse handles alone', () => {
    expect(urls('write to someone@mention.org or first.last@example.com')).toEqual([]);
    expect(urls('ping @alice@mastodon.social and @mention.org')).toEqual([]);
  });

  it('does not start a bare domain inside a word, a tag or a cashtag', () => {
    expect(urls('#mention.org $BRK.B foo_bar.com x-.com')).toEqual([]);
    expect(urls('my-site.com/x')).toEqual(['my-site.com/x']);
    expect(urls('(mention.org) "go.dev"')).toEqual(['mention.org', 'go.dev']);
  });

  it('trims sentence punctuation and keeps balanced brackets', () => {
    expect(urls('(see https://x.com) and https://en.wikipedia.org/wiki/Foo_(bar).')).toEqual([
      'https://x.com',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    ]);
  });

  it('finds only links with a scheme when schemeless is off', () => {
    expect(urls('www.example.org mention.org https://x.com', { schemeless: false })).toEqual([
      'https://x.com',
    ]);
  });

  it('stops at < for text rendered into HTML', () => {
    expect(urls('https://x.com/a<br>', { terminator: 'html' })).toEqual(['https://x.com/a']);
    expect(urls('mention.org/a<br>', { terminator: 'html' })).toEqual(['mention.org/a']);
  });

  it('gives each link its span in the text', () => {
    const text = 'a mention.org b https://x.com c';
    for (const link of findLinks(text)) expect(text.slice(link.start, link.end)).toBe(link.url);
  });
});

describe('linkPatternSource and linkFromMatch', () => {
  it('compose into a caller’s own alternation and read back the link and its offset', () => {
    const pattern = new RegExp(`(?<tag>#\\w+)|${linkPatternSource()}`, 'gu');
    const found = [...' #news mention.org'.matchAll(pattern)].map((match) => {
      const link = linkFromMatch(match.groups ?? {});
      return link ? `${(match.index ?? 0) + link.offset}:${link.value}` : match[0];
    });
    expect(found).toEqual(['#news', '7:mention.org']);
  });

  it('refuses a bare domain whose path would belong to a host with no TLD', () => {
    expect(linkFromMatch({ linkBoundary: ' ', linkDomain: 'mention.org.nope/x' })).toBeNull();
  });
});

describe('isLinkTld', () => {
  it('knows the root zone, in any case', () => {
    expect(isLinkTld('org')).toBe(true);
    expect(isLinkTld('ORG')).toBe(true);
    expect(isLinkTld('js')).toBe(false);
  });
});

describe('displayUrl', () => {
  it('drops the scheme, www. and a lone trailing slash', () => {
    expect(displayUrl('https://www.example.com/')).toBe('example.com');
    expect(displayUrl('mention.org')).toBe('mention.org');
  });

  it('cuts a long link with …', () => {
    expect(displayUrl('https://www.example.com/a/very/long/path/to/a/page')).toBe(
      'example.com/a/very/long/pat…',
    );
    expect(displayUrl('https://www.example.com/a/very/long/path/to/a/page')).toHaveLength(28);
  });
});

describe('trimUrlTrailingPunctuation and toOpenableUrl', () => {
  it('split the sentence’s punctuation off and give a scheme', () => {
    expect(trimUrlTrailingPunctuation('https://x.com.')).toEqual({
      url: 'https://x.com',
      trailing: '.',
    });
    expect(toOpenableUrl('mention.org')).toBe('https://mention.org');
    expect(toOpenableUrl('HTTP://x.com')).toBe('HTTP://x.com');
  });
});
