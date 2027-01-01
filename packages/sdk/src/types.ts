import type {
  CountryCode,
  CurrencyCode,
  JobEmploymentType,
  JobLifecycleStatus,
  JobSalaryInterval,
  JobSeniority,
  JobWorkplaceType,
  PlaceKind,
} from './vocabularies.js';

export type SearchMode = 'lexical' | 'semantic' | 'hybrid';
export type DocumentStatus =
  'discovered' | 'fetching' | 'extracted' | 'indexed' | 'blocked' | 'failed' | 'removed';
export type DocumentType =
  | 'page'
  | 'article'
  | 'news'
  | 'job'
  | 'product'
  | 'video'
  | 'event'
  | 'recipe'
  | 'profile'
  | 'documentation'
  | 'other';

/**
 * Status of an asynchronous crawl/index operation.
 *
 * `clarity.jobs` is employment. Crawl and index work is `clarity.operations`.
 */
export type OperationStatus =
  'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  idempotencyKey?: string;
}

export interface Page<T> {
  data: T[];
  nextCursor?: string;
}

export interface CitationEvidence {
  source: 'html' | 'json_ld' | 'microdata' | 'feed' | 'sitemap' | 'http';
  selector?: string;
  extractedAt: string;
}

export interface Author {
  name: string;
  url?: string;
}

export interface Document {
  id: string;
  canonicalUrl: string;
  requestedUrl?: string;
  title?: string;
  description?: string;
  content?: string;
  type: DocumentType;
  status: DocumentStatus;
  language?: string;
  publisher?: string;
  /** Bylines the page states (JSON-LD, OpenGraph, `<meta name="author">`) or its oEmbed author. */
  authors: Author[];
  publishedAt?: string;
  modifiedAt?: string;
  /**
   * The page's preview image as Clarity serves it (`GET /images/documents/…`):
   * always a compressed WebP rendition, never the site's own bytes. Append
   * `?variant=w320|w640|w1280` (the rungs of `@oxy.so/utils/image`, e.g. with
   * its `withImageVariant` / `contentImageSources`) for the size a surface
   * shows it at; without one it is the `w1280` rendition.
   */
  imageUrl?: string;
  /**
   * The site's favicon as Clarity serves it (`GET /favicons/:host`), present once
   * Clarity has fetched it. Never the site's own URL.
   */
  faviconUrl?: string;
  indexedAt?: string;
  /**
   * Where each field was read. `evidence.title.source` is `oembed` or `wayback`
   * for a card read from the publisher's oEmbed endpoint or the Internet
   * Archive's copy when the page itself could not be read, and `url` for the
   * card `/resolve` writes from a `failed` URL's own words (status `failed`).
   */
  evidence: Record<string, CitationEvidence>;
}

export interface SearchResult extends Omit<Document, 'content' | 'status'> {
  snippet?: string;
  highlights: string[];
  score: number;
}

export interface SearchRequest {
  query: string;
  mode?: SearchMode;
  types?: DocumentType[];
  domains?: string[];
  language?: string;
  publishedAfter?: string;
  publishedBefore?: string;
  limit?: number;
  cursor?: string;
}

export interface SearchResponse extends Page<SearchResult> {
  mode: SearchMode;
  degraded?: { from: 'hybrid'; to: 'lexical'; reason: string };
}

/** An article of a news story: a search result, with its image's seed colours. */
export interface NewsArticle extends SearchResult {
  /**
   * The image's seed colours, best first, as `#rrggbb`: `[0]` themes a screen
   * showing it (`BloomProvider seed`). Absent until Clarity's image has been
   * rendered; theme from a fallback seed until then.
   */
  imageSeeds?: string[];
}

export interface NewsStory {
  id: string;
  title: string;
  summary?: string;
  language?: string;
  /** `null` when the article states no publication date. */
  firstPublishedAt: string | null;
  lastPublishedAt: string | null;
  sourceCount: number;
  publisherDiversity: number;
  rankingScore: number;
  articles: NewsArticle[];
}

export interface NewsRequest {
  domains?: string[];
  /** Primary language subtag; `en` matches `en-US` and `en-GB`. */
  language?: string;
  publishedAfter?: string;
  limit?: number;
  cursor?: string;
}

/** Discover's news (`GET /news`): public, the same for every reader. */
export interface PublicNewsRequest {
  /**
   * Primary language subtags, most wanted first (`es`, `en`). Languages with
   * no news yet fall back to every language rather than an empty page.
   */
  languages?: string[];
  limit?: number;
}

export interface IndexUrlsRequest {
  urls: string[];
}
export interface ResolveRequest {
  /** Prioritize a visible, pending link even when the caller does not wait. */
  visible?: boolean;
  /** Set false for link cards to omit the full page text. Defaults to true. */
  includeContent?: boolean;
  urls: string[];
  waitMs?: number;
}
export interface ResolveResult {
  url: string;
  document?: Document;
  operationId?: string;
  /** `throttled` has no queued operation: retry after active crawl capacity frees. */
  status: DocumentStatus | 'queued' | 'throttled';
  /**
   * Why there is no fetched document: `fetch_failed` (the site refused, held six
   * hours), `fetch_unavailable` (rate limited, erroring or unreachable; retryable
   * after half an hour), `http_gone` (404/410, status `removed`) or
   * `active_crawl_quota_exceeded` (status `throttled`).
   */
  error?: {
    code: 'fetch_failed' | 'fetch_unavailable' | 'http_gone' | 'active_crawl_quota_exceeded';
    retryable: boolean;
    /** Time left before another crawl may start for this transient failure. */
    retryAfterSeconds?: number;
  };
}

/** Where an imported post's link card came from. */
export type DocumentObservationSource = 'activitypub' | 'atproto';

/**
 * The link card an imported post arrived with (an ActivityPub `Link.preview`,
 * a Bluesky `app.bsky.embed.external`), pushed so the app keeps only its id.
 * It is the remote author's description of the link, scoped to that post: it
 * never becomes or changes Clarity's {@link Document} for the URL.
 */
export interface DocumentObservationRequest {
  /** The link: a public HTTP(S) URL, at most 2,048 characters. */
  url: string;
  /** At most 300 characters. A title or a description is required. */
  title?: string;
  /** At most 1,000 characters. */
  description?: string;
  /** The image the card declares. Stored as given; Clarity does not fetch it. */
  imageUrl?: string;
  source: DocumentObservationSource;
  /** The post that carried the card: its ActivityPub id or `at://` URI. */
  subject: string;
}

export interface DocumentObservation {
  id: string;
  /** The link as the post gave it. */
  url: string;
  title?: string;
  description?: string;
  /**
   * The image address the SOURCE declared. Clarity neither fetched nor proxies
   * it: showing it would send every reader's request to a host the remote
   * author chose, so do not hotlink it.
   */
  sourceImageUrl?: string;
  source: DocumentObservationSource;
  subject: string;
  /** When this card was last pushed. */
  observedAt: string;
}

/** An asynchronous crawl/index operation — never an employment listing. */
export interface IndexOperation {
  id: string;
  kind: 'urls' | 'site' | 'recrawl' | 'removal';
  status: OperationStatus;
  pagesDiscovered: number;
  pagesCompleted: number;
  error?: { code: string; detail?: string };
  createdAt: string;
  updatedAt: string;
}

export interface Site {
  id: string;
  origin: string;
  verifiedDomainId: string;
  status: 'active' | 'paused' | 'removed';
  crawlEnabled: boolean;
  recrawlIntervalSeconds: number;
  maxPagesPerCrawl: number;
  sitemapUrls: string[];
  feedUrls: string[];
  nextCrawlAt?: string;
}

export interface CreateSiteRequest {
  origin: string;
  verifiedDomainId: string;
  sitemapUrls?: string[];
  feedUrls?: string[];
}
export type UpdateSiteRequest = Partial<
  Pick<
    Site,
    | 'crawlEnabled'
    | 'recrawlIntervalSeconds'
    | 'maxPagesPerCrawl'
    | 'sitemapUrls'
    | 'feedUrls'
    | 'status'
  >
>;
export interface UsageBucket {
  operation: 'search' | 'fetch_started' | 'page_indexed' | 'browser_render';
  quantity: number;
  periodStart: string;
  periodEnd: string;
}
/**
 * The caller's effective limits. `null` is "no limit": one of Oxy's own
 * applications has no monthly quota, site or crawl count — only the technical
 * per-minute and concurrency ceilings. Quotas are for third-party callers.
 */
export interface Quotas {
  searchesPerMonth: number | null;
  fetchesPerMonth: number | null;
  sites: number | null;
  activeCrawls: number | null;
  pagesPerCrawl: number | null;
  requestsPerMinuteCredential: number | null;
  requestsPerMinuteApplication: number | null;
  concurrentFetches: number | null;
}

export interface ClarityErrorBody {
  error: { code: string; message: string; requestId: string; details?: Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// Clarity Jobs — employment search.
//
// Ranking is produced from relevance, freshness, listing completeness and
// duplicate suppression only. No payment, subscription, advertising or other
// commercial state can influence result order.
// ---------------------------------------------------------------------------

export type JobSourceType = 'web' | 'verified_site' | 'first_party';
export type JobFieldSource = 'json_ld' | 'html' | 'feed' | 'api';

export interface JobEvidence {
  source: JobFieldSource;
  selector?: string;
  extractedAt: string;
}

export interface JobLocation {
  /** The location as the source wrote it. */
  raw: string;
  /** ISO 3166-1 alpha-2, only when the source stated a recognizable country. */
  countryCode?: CountryCode;
  country?: string;
  region?: string;
  locality?: string;
  postalCode?: string;
  /**
   * GeoNames id of the Clarity {@link Place} this location resolved to — the
   * id the publisher sent, or an unambiguous country-constrained match.
   */
  placeId?: string;
}

export interface JobSalary {
  min?: number;
  max?: number;
  /** ISO 4217. Clarity never converts between currencies. */
  currency: CurrencyCode;
  interval: JobSalaryInterval;
}

export interface JobEmployer {
  name: string;
  url?: string;
  domain?: string;
  logoUrl?: string;
}

/** One place this opening is published. Grouping never discards a source. */
export interface JobSource {
  type: JobSourceType;
  domain: string;
  canonicalUrl: string;
  applyUrl?: string;
  documentId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  status: JobLifecycleStatus;
}

export interface JobPosting {
  id: string;
  documentId: string;
  /** The external listing page. Clarity indexed it; it is not the employer. */
  canonicalUrl: string;
  applyUrl?: string;
  title: string;
  /**
   * Markdown (CommonMark subset: ATX headings, paragraphs, `-` and ordered
   * lists, `**bold**`, `_em_`, `[text](https://…)` links, `\\` hard line
   * breaks). Never contains raw HTML — render it with a Markdown renderer that
   * has HTML disabled. Structure is converted from the source's HTML; no
   * content is added.
   */
  description?: string;
  employer: JobEmployer;
  locations: JobLocation[];
  applicantLocationRequirements: string[];
  workplaceType?: JobWorkplaceType;
  employmentTypes: JobEmploymentType[];
  /** Career level, only when the source states one that maps unambiguously. */
  seniority?: JobSeniority;
  salary?: JobSalary;
  skills: string[];
  /** Markdown, same contract as `description`. */
  qualifications?: string;
  /** Markdown, same contract as `description`. */
  responsibilities?: string;
  /** Markdown, same contract as `description`. */
  educationRequirements?: string;
  /** Markdown, same contract as `description`. */
  experienceRequirements?: string;
  industry?: string;
  occupationalCategory?: string;
  /** The team or department the source files the role under, as stated. */
  department?: string;
  /** Markdown, same contract as `description`. */
  benefits?: string;
  identifier?: string;
  directApply?: boolean;
  publishedAt?: string;
  validThrough?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  status: JobLifecycleStatus;
  source: JobSource;
  otherSources: JobSource[];
  evidence: Record<string, JobEvidence>;
}

export interface JobSearchResult extends JobPosting {
  /** Plain-text excerpt of the description (no Markdown syntax). */
  snippet?: string;
  score: number;
}

export interface JobSalaryFilter {
  min?: number;
  max?: number;
  /** ISO 4217 from `CURRENCY_CODES`; anything else is a 400. */
  currency?: CurrencyCode;
  interval?: JobSalaryInterval;
}

export interface JobSearchRequest {
  /** Free text. Omit to browse by filters and freshness alone. */
  query?: string;
  mode?: SearchMode;
  /**
   * Country name or ISO 3166-1 alpha-2 code, city or region name, or a
   * macro-region key. A two-letter token must be a code in `COUNTRY_CODES`
   * (or a documented alias such as `UK`), otherwise the request is a 400.
   */
  locations?: string[];
  workplaceTypes?: JobWorkplaceType[];
  employmentTypes?: JobEmploymentType[];
  seniorities?: JobSeniority[];
  employers?: string[];
  sourceDomains?: string[];
  skills?: string[];
  salary?: JobSalaryFilter;
  publishedAfter?: string;
  publishedBefore?: string;
  /** Defaults to active only; expired and closed listings are never implied. */
  statuses?: JobLifecycleStatus[];
  includeDuplicates?: boolean;
  limit?: number;
  cursor?: string;
}

export interface JobSearchResponse extends Page<JobSearchResult> {
  mode: SearchMode;
  degraded?: { from: 'hybrid'; to: 'lexical'; reason: string };
}

export interface JobIngestRequest {
  /** Public canonical URL of the listing. */
  url: string;
  /**
   * `schema.org/JobPosting` JSON-LD. Requires a verified Clarity site for the
   * URL's host; without it the call is an ordinary index request.
   *
   * `description` (and `qualifications`, `responsibilities`,
   * `educationRequirements`, `experienceRequirements`) may be HTML — Google's
   * JobPosting convention — or Markdown / plain text. Either way Clarity stores
   * and returns Markdown with no raw HTML.
   */
  jobPosting?: Record<string, unknown> | unknown[];
  /** Set when the publisher has closed the listing. */
  closed?: boolean;
}

export interface JobIngestResult {
  url: string;
  job?: JobPosting;
  operationId?: string;
  status: 'indexed' | 'queued' | 'closed';
}

export type JobReportReason =
  'scam' | 'already_filled' | 'duplicate' | 'misleading' | 'discriminatory' | 'other';

/**
 * A reader's report about a listing. Clarity stores no reporter identity, and a
 * report is an operator signal only — it never changes a listing's position.
 */
export interface JobReportRequest {
  reason: JobReportReason;
  detail?: string;
}

export interface JobCorpusStats {
  active: number;
  byStatus: Record<string, number>;
  bySourceType: Record<string, number>;
  withSalary: number;
  grouped: number;
  clusters: number;
}

// ---------------------------------------------------------------------------
// Places — the canonical gazetteer (GeoNames, CC BY 4.0).
// ---------------------------------------------------------------------------

export interface Place {
  /** GeoNames id. Send it back as `https://www.geonames.org/<id>` in a JobPosting's `jobLocation.sameAs`. */
  id: string;
  kind: PlaceKind;
  name: string;
  asciiName: string;
  countryCode: CountryCode;
  /** GeoNames first-order administrative code, e.g. `56` (Catalonia) or `CA` (California). */
  admin1Code?: string;
  admin1Name?: string;
  /** ISO 3166-2 subdivision, only where GeoNames' admin1 code is already that code (e.g. `US-CA`). */
  subdivisionCode?: string;
  /** GeoNames population; absent where GeoNames states none (regions). */
  population?: number;
  latitude?: number;
  longitude?: number;
  /** IANA time zone. */
  timezone?: string;
}

export interface PlaceSearchRequest {
  /** Name prefix (accent- and case-insensitive); close spellings also match. */
  q: string;
  countryCode?: CountryCode;
  kind?: PlaceKind;
  /** 1–50, default 10. */
  limit?: number;
}

export interface PlaceSearchResponse {
  /** Prefix matches first, then by population. */
  data: Place[];
}

// ---------------------------------------------------------------------------
// Product feeds — public shop catalogues Clarity crawls (docs/product-feeds.mdx).
//
// Clarity keeps each source document and does not interpret it: what a product,
// a variant or a price means is the consumer's reading. A Shopify product keeps
// only its name, price and availability and the ids that tie it to its source,
// never the merchant's photos or descriptions. `clarity:index`.
// ---------------------------------------------------------------------------

/**
 * - `shopify_storefront`: a store by domain. `meta` is its `/meta.json` reduced
 *   to `name`, `currency`, `country`, `domain` and `url`; each record one
 *   `/products.json` product keyed by product id, reduced to `id`, `title`,
 *   `handle`, `updated_at` and `variants` (`id`, `title`, `price`,
 *   `compare_at_price`, `available`). No images, no descriptions; the link back
 *   is `https://<identifier>/products/<handle>`.
 * - `steam_store`: the Steam game search for one market (ISO country). `meta`
 *   is `{ country, currency, language }`; each record `{ html }`, one result row,
 *   keyed by app id.
 */
export type ProductFeedKind = 'shopify_storefront' | 'steam_store';

export interface ProductFeed {
  id: string;
  kind: ProductFeedKind;
  identifier: string;
  label: string | null;
  enabled: boolean;
  pollIntervalSeconds: number;
  lastPolledAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  /** When a walk last reached the end; `null` until the records are a whole catalogue. */
  lastCompletedAt: string | null;
  recordsSeen: number;
  meta: Record<string, unknown> | null;
}

export interface ProductFeedRegistration {
  kind: ProductFeedKind;
  identifier: string;
  label?: string;
}

export interface ProductFeedRecord {
  externalId: string;
  payload: unknown;
  changedAt: string;
  lastSeenAt: string;
}

export interface ProductFeedRecordPage {
  feed: ProductFeed;
  records: ProductFeedRecord[];
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------
// Products — shopping search, answered by Mercaria.
//
// Mercaria owns the catalogue and Clarity keeps no copy: show `source` beside
// the results. Order is Mercaria's (results by relevance, offers ranked) and
// Clarity re-ranks neither. Every amount is integer minor units in its OWN
// currency, converted by nobody; `null` when it cannot be stated.
// ---------------------------------------------------------------------------

export interface ProductSource {
  name: 'Mercaria';
  url: string;
}

export interface ProductMoney {
  amount: number;
  currency: string;
}

export type ProductAvailability =
  'in_stock' | 'out_of_stock' | 'preorder' | 'unavailable' | 'unknown';

export type ProductOfferKind = 'native' | 'external' | 'affiliate' | 'informational';

export interface ProductSearchRequest {
  /** Words, or a barcode (GTIN) — answered by exact identifier. */
  query: string;
  /** ISO 3166-1 alpha-2: only offers published for this country. */
  market?: string;
  /** 1–50. Default 20. */
  limit?: number;
  /** The previous page's `nextCursor`, verbatim, with the same query. */
  cursor?: string;
}

export interface ProductSummary {
  id: string;
  name: string;
  imageUrl: string | null;
  url: string;
  /** `null` when nobody offers it right now. */
  offers: {
    count: number;
    availability: ProductAvailability;
    lowestPrice: ProductMoney | null;
  } | null;
}

export interface ProductSearchResponse {
  results: ProductSummary[];
  nextCursor: string | null;
  source: ProductSource;
}

export interface ProductOffer {
  id: string;
  kind: ProductOfferKind;
  variantId: string;
  seller:
    | { kind: 'merchant'; name: string; domain: string | null }
    | { kind: 'store'; name: string }
    | { kind: 'person'; name: string }
    | { kind: 'unknown' };
  price: ProductMoney | null;
  availability: ProductAvailability;
  condition: { key: string; group: string } | null;
  observedAt: string | null;
  /** Mercaria's redirect for a retailer's offer, its Mercaria page for a native one, or `null`. */
  link: string | null;
  /** Publish an external link under this `rel`, naming `destinationHost` beside it. */
  rel: string | null;
  destinationHost: string | null;
  /** Open-data attribution its licence requires. */
  attribution: { name: string; homepage: string; licence: string } | null;
}

export interface ProductDetail {
  id: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  images: string[];
  url: string;
  variants: { id: string; name: string | null; gtins: string[] }[];
  /** Ranked by Mercaria. `null` while Mercaria is not serving price comparison. */
  offers: ProductOffer[] | null;
  source: ProductSource;
}
