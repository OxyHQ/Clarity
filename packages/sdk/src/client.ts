import {
  validateExperience,
  validateExperienceList,
  type ExperienceInput,
  type ExperienceValidation,
} from './experience.js';
import { resolveFaviconUrl } from './favicon.js';
import type {
  ClarityErrorBody,
  CreateSiteRequest,
  Document,
  DocumentObservation,
  DocumentObservationRequest,
  IndexOperation,
  IndexUrlsRequest,
  JobCorpusStats,
  JobIngestRequest,
  JobIngestResult,
  JobPosting,
  JobReportRequest,
  JobSearchRequest,
  JobSearchResponse,
  NewsRequest,
  PublicNewsRequest,
  NewsStory,
  Page,
  Place,
  PlaceSearchRequest,
  PlaceSearchResponse,
  ProductFeed,
  ProductFeedRecordPage,
  ProductFeedRegistration,
  ProductDetail,
  ProductSearchRequest,
  ProductSearchResponse,
  Quotas,
  RequestOptions,
  ResolveRequest,
  ResolveResult,
  SearchRequest,
  SearchResponse,
  Site,
  UpdateSiteRequest,
  UsageBucket,
} from './types.js';

export class ClarityError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly requestId: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ClarityError';
  }
}

export interface ClarityClientOptions {
  apiKey?: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string>;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Authenticated, origin-bound transport owned by Oxy; do not combine with credentials. */
  transport?: { fetch: typeof fetch; dispose(): void };
}

const DEFAULT_BASE_URL = 'https://api.clarity.surf';
const DEFAULT_TIMEOUT_MS = 15_000;
const SAFE_RETRY_DELAYS_MS = [250, 1000] as const;

export class ClarityClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: ClarityClientOptions = {}) {
    const authMethods = [
      options.apiKey,
      options.accessToken,
      options.getAccessToken,
      options.transport,
    ].filter(Boolean);
    if (authMethods.length > 1)
      throw new Error('Configure exactly one of apiKey, accessToken, getAccessToken or transport');
    if (options.transport && options.fetch) throw new Error('Transport owns fetch');
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetcher = options.transport?.fetch ?? options.fetch ?? globalThis.fetch;
    if (!this.fetcher) throw new Error('A Fetch API implementation is required');
  }

  /** Where this client's Clarity serves a site's favicon; see {@link resolveFaviconUrl}. */
  readonly faviconUrl = (pageUrlOrHost: string) =>
    resolveFaviconUrl(pageUrlOrHost, { baseUrl: this.baseUrl });

  readonly search = (request: SearchRequest, options?: RequestOptions) =>
    this.request<SearchResponse>('POST', '/v1/search', request, options);

  readonly news = (request: NewsRequest = {}, options?: RequestOptions) =>
    this.request<Page<NewsStory>>('GET', `/v1/news${query(request)}`, undefined, options);

  /**
   * Discover's news (`GET /news`): public, so it needs no credential and a
   * client constructed with none can call it. The answer is the same for
   * every reader, and shared caches may hold it for a minute.
   */
  readonly publicNews = (request: PublicNewsRequest = {}, options?: RequestOptions) =>
    this.request<{ data: NewsStory[] }>(
      'GET',
      `/news${query({ limit: request.limit, languages: request.languages?.join(',') || undefined })}`,
      undefined,
      options,
      true,
    ).then((response) => response.data);

  readonly documents = {
    get: (id: string, options?: RequestOptions) =>
      this.request<Document>('GET', `/v1/documents/${encodeURIComponent(id)}`, undefined, options),
    byUrl: (url: string, options?: RequestOptions) =>
      this.request<Document>('GET', `/v1/documents/by-url${query({ url })}`, undefined, options),
  };

  /**
   * Store the link card an imported post arrived with and get back the id to
   * keep instead of the card. Idempotent per caller, `subject` and URL: a
   * retried ingest answers the same id (and the latest card).
   */
  readonly observeDocument = (request: DocumentObservationRequest, options?: RequestOptions) =>
    this.request<{ id: string }>('POST', '/v1/documents/observations', request, options);

  /** One observation this caller stored, by id. */
  readonly getObservation = (id: string, options?: RequestOptions) =>
    this.request<DocumentObservation>(
      'GET',
      `/v1/documents/observations/${encodeURIComponent(id)}`,
      undefined,
      options,
    );

  /**
   * The observations among `ids` (at most 50) this caller stored, once each in
   * the order asked; an unknown id is left out.
   */
  readonly getObservations = (ids: readonly string[], options?: RequestOptions) =>
    this.request<{ data: DocumentObservation[] }>(
      'POST',
      '/v1/documents/observations/batch',
      { ids },
      options,
    ).then((response) => response.data);

  /** Delete an observation (the post was deleted or its account erased); succeeds if already gone. */
  readonly deleteObservation = (id: string, options?: RequestOptions) =>
    this.request<void>(
      'DELETE',
      `/v1/documents/observations/${encodeURIComponent(id)}`,
      undefined,
      options,
    );

  readonly indexing = {
    urls: (request: IndexUrlsRequest, options: RequestOptions) =>
      this.request<IndexOperation>('POST', '/v1/index/urls', request, options),
    resolve: (request: ResolveRequest, options?: RequestOptions) =>
      this.request<{ data: ResolveResult[] }>('POST', '/v1/resolve', request, options),
  };

  readonly sites = {
    list: (cursor?: string, options?: RequestOptions) =>
      this.request<Page<Site>>('GET', `/v1/sites${query({ cursor })}`, undefined, options),
    create: (request: CreateSiteRequest, options: RequestOptions) =>
      this.request<Site>('POST', '/v1/sites', request, options),
    update: (id: string, request: UpdateSiteRequest, options: RequestOptions) =>
      this.request<Site>('PATCH', `/v1/sites/${encodeURIComponent(id)}`, request, options),
    crawl: (id: string, options: RequestOptions) =>
      this.request<IndexOperation>(
        'POST',
        `/v1/sites/${encodeURIComponent(id)}/crawls`,
        {},
        options,
      ),
    removeDocument: (id: string, documentId: string, options: RequestOptions) =>
      this.request<IndexOperation>(
        'POST',
        `/v1/sites/${encodeURIComponent(id)}/removals`,
        { documentId },
        options,
      ),
  };

  /** Asynchronous crawl/index work. Employment listings are `jobs`. */
  readonly operations = {
    get: (id: string, options?: RequestOptions) =>
      this.request<IndexOperation>(
        'GET',
        `/v1/operations/${encodeURIComponent(id)}`,
        undefined,
        options,
      ),
    cancel: (id: string, options: RequestOptions) =>
      this.request<IndexOperation>(
        'POST',
        `/v1/operations/${encodeURIComponent(id)}/cancel`,
        {},
        options,
      ),
    wait: async (
      id: string,
      options: RequestOptions & { intervalMs?: number } = {},
    ): Promise<IndexOperation> => {
      while (true) {
        const operation = await this.request<IndexOperation>(
          'GET',
          `/v1/operations/${encodeURIComponent(id)}`,
          undefined,
          options,
        );
        if (['succeeded', 'partial', 'failed', 'cancelled'].includes(operation.status))
          return operation;
        await delay(options.intervalMs ?? 1000, options.signal);
      }
    },
  };

  /**
   * Clarity Jobs — employment search over public listings.
   *
   * Result order comes from relevance, freshness, listing completeness and
   * duplicate suppression. Nothing an employer pays for can change it.
   */
  /** The canonical gazetteer used to resolve job locations. */
  readonly places = {
    search: (request: PlaceSearchRequest, options?: RequestOptions) =>
      this.request<PlaceSearchResponse>(
        'GET',
        `/v1/places/search${query(request)}`,
        undefined,
        options,
      ),
    get: (id: string, options?: RequestOptions) =>
      this.request<Place>('GET', `/v1/places/${encodeURIComponent(id)}`, undefined, options),
  };

  readonly jobs = {
    search: (request: JobSearchRequest, options?: RequestOptions) =>
      this.request<JobSearchResponse>('POST', '/v1/jobs/search', request, options),
    get: (id: string, options?: RequestOptions) =>
      this.request<JobPosting>('GET', `/v1/jobs/${encodeURIComponent(id)}`, undefined, options),
    byUrl: (url: string, options?: RequestOptions) =>
      this.request<JobPosting>('GET', `/v1/jobs/by-url${query({ url })}`, undefined, options),
    /** Hand Clarity a listing that was just published, updated or closed. */
    ingest: (request: JobIngestRequest, options: RequestOptions) =>
      this.request<JobIngestResult>('POST', '/v1/jobs/ingest', request, options),
    /** Report a listing. Anonymous, and never a ranking input. */
    report: (id: string, request: JobReportRequest, options?: RequestOptions) =>
      this.request<{ status: 'received' }>(
        'POST',
        `/v1/jobs/${encodeURIComponent(id)}/report`,
        request,
        options,
      ),
    stats: (options?: RequestOptions) =>
      this.request<JobCorpusStats>('GET', '/v1/jobs/stats', undefined, options),
  };

  /**
   * Product feeds — public shop catalogues Clarity crawls under robots.txt, its
   * own agent and a polite pace. `register` is idempotent: call it before
   * reading, and it answers the feed already registered for that source.
   */
  readonly productFeeds = {
    register: (request: ProductFeedRegistration, options?: RequestOptions) =>
      this.request<ProductFeed>('PUT', '/v1/product-feeds', request, options),
    get: (id: string, options?: RequestOptions) =>
      this.request<ProductFeed>(
        'GET',
        `/v1/product-feeds/${encodeURIComponent(id)}`,
        undefined,
        options,
      ),
    records: (
      id: string,
      page: { cursor?: string; limit?: number } = {},
      options?: RequestOptions,
    ) =>
      this.request<ProductFeedRecordPage>(
        'GET',
        `/v1/product-feeds/${encodeURIComponent(id)}/records${query(page)}`,
        undefined,
        options,
      ),
  };

  /**
   * Clarity Products — shopping search, answered by Mercaria.
   *
   * Mercaria owns the catalogue (every seller, new and secondhand, plus the
   * retailers and open-data prices it ingests); Clarity reads it at query time
   * and keeps no copy. Results and offers keep Mercaria's order. A search counts
   * against the monthly search quota.
   */
  readonly products = {
    search: (request: ProductSearchRequest, options?: RequestOptions) =>
      this.request<ProductSearchResponse>('POST', '/v1/products/search', request, options),
    get: (id: string, options?: RequestOptions) =>
      this.request<ProductDetail>(
        'GET',
        `/v1/products/${encodeURIComponent(id)}`,
        undefined,
        options,
      ),
  };

  /** Public work history, independently owned by Clarity; writes require a user session. */
  readonly experience = {
    list: (userId: string, options?: RequestOptions) =>
      this.request<unknown>(
        'GET',
        `/api/experience/users/${encodeURIComponent(userId)}`,
        undefined,
        options,
        true,
      ).then((value) => checked(validateExperienceList(value))),
    create: (input: ExperienceInput, options?: RequestOptions) =>
      this.request<unknown>('POST', '/api/experience', input, options).then((value) =>
        checked(validateExperience(value)),
      ),
    update: (id: string, input: ExperienceInput, options?: RequestOptions) =>
      this.request<unknown>(
        'PUT',
        `/api/experience/${encodeURIComponent(id)}`,
        input,
        options,
      ).then((value) => checked(validateExperience(value))),
    delete: (id: string, options?: RequestOptions) =>
      this.request<void>('DELETE', `/api/experience/${encodeURIComponent(id)}`, undefined, options),
    clear: (options?: RequestOptions) =>
      this.request<void>('DELETE', '/api/experience', undefined, options),
  };

  readonly usage = {
    get: (cursor?: string, options?: RequestOptions) =>
      this.request<Page<UsageBucket>>('GET', `/v1/usage${query({ cursor })}`, undefined, options),
    quotas: (options?: RequestOptions) =>
      this.request<Quotas>('GET', '/v1/quotas', undefined, options),
  };

  /** Release the Oxy transport's session subscription and pending requests. */
  dispose(): void {
    this.options.transport?.dispose();
  }

  private async token(): Promise<string> {
    if (this.options.apiKey) return this.options.apiKey;
    if (this.options.accessToken) return this.options.accessToken;
    const token = await this.options.getAccessToken?.();
    if (!token) throw new Error('getAccessToken returned no token');
    return token;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {},
    publicRead = false,
  ): Promise<T> {
    const safe = method === 'GET';
    const attempts = safe && !this.options.transport ? SAFE_RETRY_DELAYS_MS.length + 1 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
        options.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
      const onAbort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const response = await this.fetcher(`${this.baseUrl}${path}`, {
          method,
          redirect: 'error',
          headers: {
            ...(!this.options.transport &&
            (!publicRead ||
              this.options.apiKey ||
              this.options.accessToken ||
              this.options.getAccessToken)
              ? { authorization: `Bearer ${await this.token()}` }
              : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
        if (response.status === 204) return undefined as T;
        if (response.ok) return (await response.json()) as T;
        if (safe && attempt + 1 < attempts && (response.status === 429 || response.status >= 500)) {
          await delay(retryDelay(response, attempt), options.signal);
          continue;
        }
        const payload = (await response.json().catch(() => undefined)) as
          | ClarityErrorBody
          | undefined;
        throw new ClarityError(
          payload?.error.message ?? `Clarity request failed with ${response.status}`,
          payload?.error.code ?? 'request_failed',
          response.status,
          payload?.error.requestId ?? response.headers.get('x-request-id') ?? 'unknown',
          payload?.error.details,
        );
      } finally {
        clearTimeout(timeout);
        options.signal?.removeEventListener('abort', onAbort);
      }
    }
    throw new Error('Unreachable retry state');
  }
}

/** A response that does not match the contract is a deployment mismatch, not data. */
function checked<T>(validation: ExperienceValidation<T>): T {
  if (validation.success) return validation.data;
  const where = validation.issues.map((issue) => issue.path.join('.') || '(root)').join(', ');
  throw new TypeError(`Clarity returned an Experience response outside the contract: ${where}`);
}

function query(values: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      value.forEach((item) => {
        params.append(key, String(item));
      });
    } else {
      params.set(key, String(value));
    }
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : '';
}

function retryDelay(response: Response, attempt: number): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  return SAFE_RETRY_DELAYS_MS[attempt] ?? SAFE_RETRY_DELAYS_MS[SAFE_RETRY_DELAYS_MS.length - 1];
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timeout = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timeout);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
