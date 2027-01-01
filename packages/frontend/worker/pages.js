/**
 * What clarity.surf says without JavaScript: the pages listed in the sitemap,
 * their head and their words. Every claim here is one the README, `docs/` or the
 * app's own strings make; change this with the product, and move `updated` (and
 * the same <lastmod> in `public/sitemap.xml`) when a page's words change.
 */
export const SITE = 'https://clarity.surf';
export const HOME_URL = `${SITE}/`;

const DESCRIPTION =
  'Clarity is an AI-powered search engine by Oxy. Get answers with source citations, deep research, and follow-up questions.';

export const PAGES = {
  '/': {
    updated: '2026-12-04',
    title: 'Clarity | AI Search by Oxy',
    description: DESCRIPTION,
    heading: 'Clarity, AI search by Oxy',
    intro: `${DESCRIPTION} It searches the web, jobs, news and markets.`,
    sections: [
      {
        title: 'Answers with their sources',
        text: "Ask a question and read the answer with its sources and citations: the pages Clarity's index returned. Web search is on unless you turn it off. Deep research, which depends on your Clarity plan, shows its progress as it works. You can pick a power level and keep asking follow-up questions.",
      },
      {
        title: 'Jobs',
        text: "Find work across the public web. Clarity indexes public job postings and normalizes them. The employer's own listing stays the source, and payment never changes where a listing ranks.",
      },
      {
        title: 'Shopping',
        text: "Find products and compare offers. Product search is answered by Mercaria: its catalogue, every seller's offer, in Mercaria's own order, with prices in each seller's own currency.",
      },
      {
        title: 'News and markets',
        text: 'Discover brings the latest news from pages Clarity has indexed. Finance shows live cryptocurrency prices, refreshed every minute. Stock and index quotes are not served.',
      },
      {
        title: 'Your account and your conversations',
        text: "Clarity's assistant is an agent in Gemies. You ask under your own Oxy account, your Gemies credits pay for it, and your search history is kept in Gemies. Job and product search do not identify you.",
      },
      {
        title: 'For developers',
        text: 'The @clarity.surf/sdk package is the public SDK for Search, Jobs, Indexing and News. External clients use a scoped Oxy API key.',
      },
    ],
  },
  '/jobs': {
    updated: '2026-12-04',
    title: 'Jobs: find work across the public web | Clarity',
    description:
      "Search public job postings that Clarity indexes and normalizes. The employer's own listing stays the source, and searching never identifies you to an employer.",
    heading: 'Find work across the public web',
    intro:
      "Clarity indexes public job postings and normalizes them. The employer's own listing stays the source.",
    sections: [
      {
        title: 'Search and filter',
        text: 'Search by role, skill or keyword, and by city, country or region. Narrow the results by workplace (remote, hybrid or on-site), employment type, seniority, minimum yearly salary and how recently the job was posted.',
      },
      {
        title: 'What a listing says',
        text: 'A field the source did not state is left out rather than guessed. When the same job is published in more than one place, the other sources are named. Expired and withdrawn listings are not in the default results.',
      },
      {
        title: 'No paid ranking',
        text: 'Employers may pay for publishing and tooling, never for ranking. Reports of a listing are reviewed by Clarity operators and never change where it appears in results.',
      },
      {
        title: 'What Clarity is not',
        text: 'Clarity is not the employer and does not receive applications. It keeps no CV or candidate store. Clarity Jobs shows public postings only, and searching or opening a listing never identifies you to an employer.',
      },
    ],
  },
  '/shopping': {
    updated: '2026-12-04',
    title: 'Shopping: find products and compare offers | Clarity',
    description:
      "Search products and compare sellers' offers. Results come from Mercaria's catalogue, in Mercaria's own order, with prices in each seller's own currency.",
    heading: 'Find products and compare offers',
    intro:
      "Product search answered by Mercaria: its catalogue, every seller's offer, in Mercaria's own order. Prices are shown in each seller's own currency.",
    sections: [
      {
        title: 'What you can search',
        text: 'Products to buy new from shops, secondhand from people, and the retailers and open-data prices that Mercaria ingests. Search by product, brand or model.',
      },
      {
        title: 'Compare offers',
        text: 'A product page lists its offers with seller, price, condition and availability as Mercaria states them. When Mercaria cannot state a price, none is shown. Each offer links to where you can view or buy it. When price comparison is temporarily unavailable, that does not mean nobody sells the product.',
      },
      {
        title: 'No re-ranking',
        text: 'Products and offers come from Mercaria. Clarity does not sell them, does not re-rank them and does not convert prices. Clarity plans and payments have no say in where a product appears, and searching never identifies you.',
      },
    ],
  },
};
