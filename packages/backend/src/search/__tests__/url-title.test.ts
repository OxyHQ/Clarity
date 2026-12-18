import { describe, expect, it } from 'vitest';

import { titleFromUrl, urlDocument } from '../url-title.js';

describe('titles from URLs', () => {
  it('uses the exact public wiki page name without query parameters or encoded controls', () => {
    const wiki = 'https://wiki.example/wiki/';
    expect(titleFromUrl(wiki + 'Fichier:BlueMap.png?campaign=ignored')).toBe('Fichier:BlueMap.png');
    expect(titleFromUrl(wiki + 'Ci%C3%A8ncia_del_clima')).toBe('Ciència del clima');
    expect(titleFromUrl(wiki + 'File%2F123')).toBeUndefined();
    expect(titleFromUrl(wiki + '12345678')).toBeUndefined();
    expect(titleFromUrl(wiki + 'cat%0Atext')).toBeUndefined();
  });
  it('labels opaque status and campaign routes with URL evidence only', () => {
    for (const [url, title] of [
      ['https://x.com/person/status/123456789?ref=source', 'X · Post #123456789'],
      ['https://twitter.com/i/web/status/987654321', 'X · Post #987654321'],
      ['https://nyti.ms/4Ab12cd?ref=source', 'The New York Times · nyti.ms/4Ab12cd'],
      ['https://nytimes.visitlink.me/AbczCd?ref=source', 'nytimes.visitlink.me/AbczCd'],
      ['https://steady.page/de/antritt/about?ref=source', 'Steady · antritt'],
      ['https://chuffed.org/project/123456', 'Chuffed · Fundraiser #123456'],
      [
        'https://www.chuffed.org/project/1234abcd-1234-4321-1234-123456789abc/',
        'Chuffed · Fundraiser #1234abcd…',
      ],
    ] as const) {
      const card = urlDocument(url);
      expect(card).toMatchObject({
        title,
        status: 'failed',
        evidence: { title: { source: 'url' } },
      });
      expect(card).not.toHaveProperty('description');
      expect(card).not.toHaveProperty('imageUrl');
    }
    expect(titleFromUrl('https://steady.page.example/de/antritt/about')).toBeUndefined();
    expect(titleFromUrl('https://steady.page/de/antritt/posts/123')).toBeUndefined();
    expect(titleFromUrl('https://nytimes.visitlink.me.fake/AbczCd')).toBeUndefined();
    expect(titleFromUrl('https://nyti.ms.example/4Ab12cd')).toBeUndefined();
    expect(titleFromUrl('https://x.com.example/test/status/123')).toBeUndefined();
    expect(titleFromUrl('https://chuffed.org/other/123')).toBeUndefined();
    expect(titleFromUrl('https://chuffed.org/project/books-for-everyone')).toBe(
      'Books for everyone',
    );
  });

  it('reads the headline a path spells, skipping ids, and writes nothing from opaque URLs', () => {
    expect(
      titleFromUrl(
        'https://www.wzzm13.com/article/news/local/grfd-crews-fight-house-fire-on-temple-street-in-grand-rapids/69-ca53102e-ec0e-4e15-9f36-23a0ec26a7ef',
      ),
    ).toBe('Grfd crews fight house fire on temple street in grand rapids');
    expect(
      titleFromUrl(
        'https://www.cbc.ca/news/canada/danny-cleary-community-centre-9.7407278?cmp=rss',
      ),
    ).toBe('Danny cleary community centre');
    expect(titleFromUrl('https://example.com/2026/09/18/tech/google-gemini-ai.html')).toBe(
      'Google gemini ai',
    );
    expect(titleFromUrl('https://www.youtube.com/watch?v=abc')).toBeUndefined();
    expect(
      titleFromUrl('https://example.com/p/01a1a46e-7be1-7ffb-a248-76e5a59daee3'),
    ).toBeUndefined();
    expect(urlDocument('https://www.example.com/a-real-headline-here')).toMatchObject({
      status: 'failed',
      publisher: 'example.com',
      evidence: { title: { source: 'url' } },
    });
  });
});
