/**
 * The HTML clarity.surf serves for an address. The export is one `index.html`
 * (`web.output: "single"`, built from `public/index.html`), so what differs per
 * address is written into that shell here: its head, whether a search engine may
 * list it, and the words readable without the app.
 */
import { HOME_URL, PAGES, SITE } from './pages.js';

const escapeHtml = (value) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** JSON for a <script>: `<` can never close the tag early. */
const jsonForScript = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

const HOME_JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': 'https://oxy.so/#organization',
      name: 'Oxy',
      url: 'https://oxy.so/',
    },
    {
      '@type': 'WebSite',
      '@id': `${HOME_URL}#website`,
      name: 'Clarity',
      url: HOME_URL,
      description: PAGES['/'].description,
      publisher: { '@id': 'https://oxy.so/#organization' },
    },
    {
      '@type': 'WebApplication',
      '@id': `${HOME_URL}#app`,
      name: 'Clarity',
      url: HOME_URL,
      description: PAGES['/'].description,
      applicationCategory: 'SearchApplication',
      operatingSystem: 'Web',
      publisher: { '@id': 'https://oxy.so/#organization' },
    },
  ],
};

/** The tags of a listed page. The social image tags are already in the shell. */
function headTags(path, { title, description }) {
  const url = `${SITE}${path}`;
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  return [
    `<meta name="description" content="${d}">`,
    `<link rel="canonical" href="${url}">`,
    '<meta property="og:site_name" content="Clarity">',
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:title" content="${t}">`,
    `<meta property="og:description" content="${d}">`,
    `<meta name="twitter:title" content="${t}">`,
    `<meta name="twitter:description" content="${d}">`,
    // Hide prerendered SEO content for JS-enabled browsers; noscript keeps it for crawlers.
    '<style id="seo-prerender-hide">#static-page{display:none!important}</style>',
    '<noscript><style>#static-page{display:flex!important}</style></noscript>',
    ...(path === '/'
      ? [`<script type="application/ld+json">${jsonForScript(HOME_JSON_LD)}</script>`]
      : []),
  ].join('');
}

/**
 * Words readable before (and without) the app. It sits inside `#root`, so React
 * replaces it when it mounts. The shell stops the body scrolling, so this scrolls
 * itself.
 */
function staticBody({ heading, intro, sections }) {
  return `<main id="static-page"><style>
#static-page{flex:1;overflow-y:auto;padding:40px 24px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.6;background:#f9f3ea;color:#1c1a14}
#static-page>*{display:block;max-width:640px;margin-left:auto;margin-right:auto}
#static-page h1{font-size:32px;line-height:1.2}
#static-page h2{font-size:20px;margin-top:28px;margin-bottom:4px}
#static-page a{color:inherit;margin-right:16px}
#static-page footer{margin-top:24px}
@media (prefers-color-scheme:dark){#static-page{background:#100e09;color:#f9f3ea}}
</style><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(intro)}</p>${sections
    .map(({ title, text }) => `<h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p>`)
    .join(
      '',
    )}<nav><a href="/">Search</a> <a href="/jobs">Jobs</a> <a href="/shopping">Shopping</a> <a href="https://oxy.so/company/transparency/policies/terms-of-service">Terms of Service</a> <a href="https://oxy.so/company/transparency/policies/privacy">Privacy Policy</a></nav><footer><a href="https://oxy.so/">Built by Oxy</a> <a href="https://mention.org/">Mention</a></footer></main>`;
}

/**
 * The shell as the page at `path`: a listed page, or (`path` undefined) a screen
 * with nothing to list, or no screen at all (`missing`).
 */
export function renderDocument(shell, { path, missing = false }) {
  const page = path === undefined ? undefined : PAGES[path];
  if (!page) {
    const title = missing ? '<title>Not found | Clarity</title>' : '<title>Clarity</title>';
    return shell
      .replace(/<title>[\s\S]*?<\/title>/i, title)
      .replace('</head>', '<meta name="robots" content="noindex"></head>');
  }
  // Replacer functions: copy may contain `$`.
  return shell
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(page.title)}</title>`)
    .replace(/<meta\s+(?:name|property)="(?:description|og:title|og:description)"[^>]*>/gi, '')
    .replace('</head>', () => `${headTags(path, page)}</head>`)
    .replace('<div id="root"></div>', () => `<div id="root">${staticBody(page)}</div>`);
}
