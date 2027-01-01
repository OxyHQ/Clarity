import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MENTION_URL, OXY_URL, PRIVACY_URL, TERMS_URL } from '../site-links.js';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';

const root = path.resolve(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

/** The frontend's own source: what ships in the app or the Worker. */
function sources(): string[] {
  return ['app', 'components', 'hooks', 'lib', 'worker']
    .flatMap((dir) =>
      readdirSync(path.join(root, dir), { recursive: true }).map((f) => `${dir}/${f}`),
    )
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.(tsx?|jsx?)$/.test(file) && !/__tests__/.test(file));
}

describe('the footer and legal links', () => {
  it('point at the final addresses', () => {
    expect(OXY_URL).toBe('https://oxy.so/');
    expect(MENTION_URL).toBe('https://mention.org/');
    expect(TERMS_URL).toBe('https://oxy.so/transparency/legal/terms/');
    expect(PRIVACY_URL).toBe('https://oxy.so/transparency/legal/privacy/');
  });

  it('are written once: no source names a legal address or an old policy path itself', () => {
    for (const file of sources().filter((f) => f !== 'lib/site-links.js')) {
      const text = read(file);
      expect(text, file).not.toContain('/transparency/');
      expect(text, file).not.toContain('mention.org');
    }
  });

  it('reach the sidebar, the hydrated footer and the prerendered page from that one module', () => {
    expect(read('components/sidebar.tsx')).toMatch(
      /TERMS_URL[\s\S]*PRIVACY_URL|PRIVACY_URL[\s\S]*TERMS_URL/,
    );
    const footer = read('components/site-footer.tsx');
    for (const name of ['MENTION_URL', 'OXY_URL', 'TERMS_URL', 'PRIVACY_URL']) {
      expect(footer).toContain(name);
    }
    expect(footer).not.toMatch(/nofollow|ugc|sponsored/);
    expect(read('components/chat-page-content.tsx')).toContain('<SiteFooter />');
    expect(read('worker/document.js')).toContain("from '../lib/site-links.js'");
  });

  it('are labelled in every locale the app ships, with the English label exact', () => {
    expect(en.footer).toEqual({ mention: 'Mention', builtByOxy: 'Built by Oxy' });
    for (const locale of [en, es]) {
      expect(locale.footer.mention).toBeTruthy();
      expect(locale.footer.builtByOxy).toBeTruthy();
      expect(locale.sidebar.termsOfService).toBeTruthy();
      expect(locale.sidebar.privacyPolicy).toBeTruthy();
    }
    expect(es.footer.builtByOxy).not.toBe(en.footer.builtByOxy);
    expect(es.sidebar.termsOfService).not.toBe(en.sidebar.termsOfService);
    expect(es.sidebar.privacyPolicy).not.toBe(en.sidebar.privacyPolicy);
  });
});
