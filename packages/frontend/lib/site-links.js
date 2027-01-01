/**
 * The off-site addresses Clarity's footer and legal links point at. One module,
 * read by the web Worker (the HTML served before JavaScript runs) and by the app
 * (the footer and sidebar it renders once hydrated), so the two can never name
 * different addresses.
 */
export const OXY_URL = 'https://oxy.so/';
export const MENTION_URL = 'https://mention.org/';
export const TERMS_URL = 'https://oxy.so/transparency/legal/terms/';
export const PRIVACY_URL = 'https://oxy.so/transparency/legal/privacy/';
