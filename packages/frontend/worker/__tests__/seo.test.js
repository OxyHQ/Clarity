import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import worker from '../index.js';
import { PAGES, SITE } from '../pages.js';
import { APP_ROUTES } from '../routes.js';

const root = path.resolve(__dirname, '../..');
const publicFile = (name) => readFileSync(path.join(root, 'public', name), 'utf8');

/** The export's template, with the title Expo writes into it. */
const SHELL = publicFile('index.html').replace('%WEB_TITLE%', 'Clarity');

/** The asset server with `not_found_handling = "none"`: the files it has, else a 404. */
const FILES = {
  '/': [SHELL, 'text/html; charset=utf-8'],
  '/llms.txt': [publicFile('llms.txt'), 'text/plain'],
  '/robots.txt': [publicFile('robots.txt'), 'text/plain'],
};
const env = {
  ASSETS: {
    fetch: async (request) => {
      const file = FILES[new URL(request.url).pathname];
      return file
        ? new Response(file[0], { headers: { 'content-type': file[1], etag: '"shell"' } })
        : new Response('', { status: 404 });
    },
  },
};

const get = (pathname, init) => worker.fetch(new Request(`${SITE}${pathname}`, init), env);

const all = (html, pattern) => [...html.matchAll(pattern)].map((match) => match[1]);

/** The screens under `app/`, named as `routes.js` names them. */
function screens() {
  return readdirSync(path.join(root, 'app'), { recursive: true })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.tsx?$/.test(file) && !/(^|\/)(_layout|\+|__tests__)/.test(file))
    .map((file) => {
      const segments = file
        .replace(/\.tsx?$/, '')
        .split('/')
        .filter((s) => s !== 'index' && !s.startsWith('('));
      return `/${segments.join('/')}`;
    })
    .sort();
}

describe('the web Worker', () => {
  it('hides the prerendered content via CSS for JS-enabled browsers', async () => {
    // Home page
    const home = await get('/');
    const homeHtml = await home.text();
    expect(homeHtml).toContain('id="seo-prerender-hide"');
    expect(homeHtml).toContain('#static-page{display:none!important}');
    expect(homeHtml).toContain(
      '<noscript><style>#static-page{display:flex!important}</style></noscript>',
    );
    // Style must appear before <body (it's in <head>, before </head>)
    const styleIdx = homeHtml.indexOf('id="seo-prerender-hide"');
    const bodyIdx = homeHtml.indexOf('<body');
    expect(styleIdx).toBeGreaterThan(-1);
    expect(bodyIdx).toBeGreaterThan(-1);
    expect(styleIdx).toBeLessThan(bodyIdx);
    // Prerender text still present for crawlers
    expect(homeHtml).toContain('id="static-page"');

    // Another prerendered route (e.g. /jobs)
    const jobs = await get('/jobs');
    const jobsHtml = await jobs.text();
    expect(jobsHtml).toContain('id="seo-prerender-hide"');
    expect(jobsHtml).toContain('#static-page{display:none!important}');
    expect(jobsHtml).toContain(
      '<noscript><style>#static-page{display:flex!important}</style></noscript>',
    );
    expect(jobsHtml).toContain('id="static-page"');
  });

  it('links Mention, Oxy and the legal pages with plain anchors on every listed page', async () => {
    for (const pathname of Object.keys(PAGES)) {
      const html = await (await get(pathname)).text();
      expect(html).toContain('<a href="https://mention.org/">Mention</a>');
      expect(html).toContain('<a href="https://oxy.so/">Built by Oxy</a>');
      expect(html).toContain(
        '<a href="https://oxy.so/transparency/legal/terms/">Terms of Service</a>',
      );
      expect(html).toContain(
        '<a href="https://oxy.so/transparency/legal/privacy/">Privacy Policy</a>',
      );
      expect(html).not.toContain('/company/transparency/');
      // The anchors sit inside the prerendered body, and none asks to be ignored.
      const body = html.slice(html.indexOf('<main id="static-page">'), html.indexOf('</main>'));
      expect(body).toContain('<footer>');
      expect(body).not.toMatch(/nofollow|ugc|sponsored/);
    }
  });

  it('lists every screen under app/, and nothing else', () => {
    expect([...APP_ROUTES].sort()).toEqual(screens());
  });

  it('serves each listed page with its own head, one h1 and its words', async () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const [pathname, page] of Object.entries(PAGES)) {
      const response = await get(pathname);
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(response.headers.get('x-robots-tag')).toBeNull();
      expect(response.headers.get('etag')).toBeNull();
      expect(html).not.toContain('noindex');
      expect(all(html, /<title>(.*?)<\/title>/g)).toHaveLength(1);
      expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
      expect(all(html, /<meta name="description" content="(.*?)"/g)).toHaveLength(1);
      expect(all(html, /<link rel="canonical" href="(.*?)">/g)).toEqual([`${SITE}${pathname}`]);
      for (const tag of [
        'og:type',
        'og:url',
        'og:title',
        'og:description',
        'og:image',
        'twitter:card',
        'twitter:title',
        'twitter:description',
        'twitter:image',
      ]) {
        expect(all(html, new RegExp(`="(${tag})"`, 'g')), tag).toHaveLength(1);
      }
      titles.add(page.title);
      descriptions.add(page.description);
      const words = /<main id="static-page">.*<\/main>/s
        .exec(html)[0]
        .replace(/<style>.*<\/style>/s, '')
        .replace(/<[^>]+>/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
      expect(words.length).toBeGreaterThanOrEqual(150);
    }
    expect(titles.size).toBe(Object.keys(PAGES).length);
    expect(descriptions.size).toBe(Object.keys(PAGES).length);
  });

  it('describes the site as JSON-LD on the home page only', async () => {
    const home = await (await get('/')).text();
    const data = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(home)[1]);
    expect(data['@graph'].map((node) => node['@type'])).toEqual([
      'Organization',
      'WebSite',
      'WebApplication',
    ]);
    expect(await (await get('/jobs')).text()).not.toContain('ld+json');
  });

  it('answers the app screens it does not list with a 200 and noindex', async () => {
    for (const pathname of [
      '/discover',
      '/finance',
      '/history',
      '/c/abc',
      '/jobs/abc',
      '/shopping/abc',
      '/settings',
      '/settings/billing',
      '/subscribe',
      '/(biglayout)/subscribe',
      '/reset-password',
    ]) {
      const response = await get(pathname);
      expect([pathname, response.status]).toEqual([pathname, 200]);
      expect(response.headers.get('x-robots-tag')).toBe('noindex');
      const html = await response.text();
      expect(html).not.toContain('rel="canonical"');
      expect(html).not.toContain('id="static-page"');
    }
  });

  it('answers any other address with a 404', async () => {
    for (const pathname of ['/nope', '/register', '/library', '/roles', '/developers', '/c']) {
      const response = await get(pathname);
      expect([pathname, response.status]).toEqual([pathname, 404]);
      expect(response.headers.get('x-robots-tag')).toBe('noindex');
      expect(await response.text()).toContain('<title>Not found | Clarity</title>');
    }
    expect((await get('/nope', { method: 'HEAD' })).status).toBe(404);
  });

  it('never answers a missing file with HTML', async () => {
    for (const pathname of ['/llms-full.txt', '/_expo/static/js/web/old.js', '/a.xml']) {
      const response = await get(pathname);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    }
  });

  it('serves llms.txt as UTF-8 text and leaves robots.txt alone', async () => {
    const llms = await get('/llms.txt');
    expect(llms.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await llms.text()).toMatch(/^# Clarity\n/);
    const robots = await (await get('/robots.txt')).text();
    expect(all(robots, /^Sitemap: (.*)$/gm)).toEqual([`${SITE}/sitemap.xml`]);
    expect(robots).toContain('User-agent: GPTBot\nDisallow: /\n');
    expect(robots).toContain('User-agent: Google-Extended\nAllow: /\n');
  });

  it('has a sitemap of exactly the listed pages, each with the date its words changed', () => {
    const entries = [
      ...publicFile('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>\s*<lastmod>(.*?)<\/lastmod>/g),
    ].map(([, loc, lastmod]) => [loc, lastmod]);
    expect(entries).toEqual(
      Object.entries(PAGES).map(([pathname, page]) => [`${SITE}${pathname}`, page.updated]),
    );
  });
});
