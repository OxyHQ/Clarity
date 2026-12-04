/**
 * Clarity web Worker -- serves the Expo web export: real pages, real files, real 404s.
 *
 * Moved here from `public/_worker.js` when the app left Cloudflare Pages for a
 * Worker. It has to keep running as the Worker `main` rather than becoming Pages
 * Advanced Mode again: `public/_worker.js` was only ever loaded by Pages, and
 * under a Worker that path is inert AND uploaded as a public asset.
 *
 * The export is one `index.html`, and the asset server answers a miss with a 404
 * (`not_found_handling = "none"`). What a miss means is decided here: an address
 * the app has a screen for (`routes.js`) is the shell with a 200, anything else
 * is a 404, and a missing file (a stale hashed bundle) is never answered with
 * HTML.
 *
 * Headers of the asset files are owned by public/_headers.
 */
import { renderDocument } from './document.js';
import { PAGES } from './pages.js';
import { isAppRoute, screenPath } from './routes.js';

const STATIC_EXTENSIONS = new Set([
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.map',
  '.wasm',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.svg',
  '.ico',
  '.webp',
  '.avif',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.mp4',
  '.webm',
  '.ogg',
  '.wav',
  '.pdf',
  '.xml',
  '.txt',
]);

function getExtension(pathname) {
  const lastDot = pathname.lastIndexOf('.');
  return lastDot === -1 ? '' : pathname.slice(lastDot).toLowerCase();
}

function missingFile() {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * The shell as the page at this address. A 404 is still the shell, so the app
 * draws its own not-found screen.
 */
async function page(request, env) {
  const url = new URL(request.url);
  const shell = await env.ASSETS.fetch(new Request(new URL('/', url)));
  if (!shell.ok) return shell;

  const found = isAppRoute(url.pathname);
  const path = screenPath(url.pathname);
  const listed = found && Object.hasOwn(PAGES, path);
  const html = renderDocument(await shell.text(), {
    path: listed ? path : undefined,
    missing: !found,
  });

  const headers = new Headers(shell.headers);
  // The asset's validators and length describe the shell, not this page.
  for (const name of ['content-encoding', 'content-length', 'etag', 'last-modified']) {
    headers.delete(name);
  }
  headers.set('content-type', 'text/html; charset=utf-8');
  if (!listed) headers.set('x-robots-tag', 'noindex');
  if (!found) headers.set('cache-control', 'no-store');
  return new Response(request.method === 'HEAD' ? null : html, {
    status: found ? 200 : 404,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    if (isRead && pathname === '/') return page(request, env);

    const response = await env.ASSETS.fetch(request);
    if (isRead && response.status === 404) {
      return STATIC_EXTENSIONS.has(getExtension(pathname)) ? missingFile() : page(request, env);
    }
    if (pathname === '/llms.txt' && response.ok) {
      const llms = new Response(response.body, response);
      llms.headers.set('content-type', 'text/plain; charset=utf-8');
      return llms;
    }
    return response;
  },
};
