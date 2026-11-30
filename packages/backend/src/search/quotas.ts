import type { CrawlCallerKind } from './crawl-authority.js';
import { and, eq, gt, isNull, lte, or, type SQL, sql } from 'drizzle-orm';

import { DATABASE_CASING } from '@oxy.so/db';
import { PgDialect } from 'drizzle-orm/pg-core';
import type postgres from 'postgres';

import { getDb, getSqlClient, type ClarityExecutor } from '../db/index.js';
import {
  searchQuotaGrants,
  searchRateLimitBuckets,
  searchUsageEvents,
  searchUsageRollups,
} from '../db/schema/index.js';

export const SANDBOX_QUOTAS = {
  search_month: 10_000,
  fetch_month: 5_000,
  sites: 1,
  active_crawls: 2,
  pages_per_crawl: 5_000,
  requests_minute_credential: 60,
  requests_minute_application: 300,
  concurrent_fetches: 2,
} as const;

export type QuotaMetric = keyof typeof SANDBOX_QUOTAS;

/**
 * What one of Oxy's own applications may use: no monthly quota, no site or
 * crawl count — quotas are for third parties — and only the technical ceilings
 * that keep one runaway caller from starving the service. What a PERSON may do
 * (their plan, their credits) is the calling product's to enforce, not Clarity's.
 */
export const INTERNAL_QUOTAS: Readonly<Record<QuotaMetric, number>> = Object.freeze({
  search_month: Number.POSITIVE_INFINITY,
  fetch_month: Number.POSITIVE_INFINITY,
  sites: Number.POSITIVE_INFINITY,
  active_crawls: Number.POSITIVE_INFINITY,
  pages_per_crawl: SANDBOX_QUOTAS.pages_per_crawl,
  requests_minute_credential: 6_000,
  requests_minute_application: 6_000,
  concurrent_fetches: 8,
});

/** Whose quota: the paying account, and which side of the ecosystem it calls from. */
export interface QuotaSubject {
  accountId: string;
  authority?: 'first_party' | 'external';
}
/** An empty application ledger key means a shared session, never an authenticated app. */
export function applicationLedgerKey(subject: { applicationId: string | null }): string {
  return subject.applicationId ?? '';
}

export interface QuotaPrincipal extends QuotaSubject {
  applicationId: string | null;
  credentialId?: string;
  kind?: CrawlCallerKind | 'legacy';
}

export type BillableOperation = 'search' | 'fetch_started' | 'page_indexed' | 'browser_render';

const operationMetric: Partial<Record<BillableOperation, QuotaMetric>> = {
  search: 'search_month',
  fetch_started: 'fetch_month',
};

export async function effectiveQuota(
  executor: ClarityExecutor,
  subject: QuotaSubject,
  metric: QuotaMetric,
  now = new Date(),
): Promise<number> {
  if (subject.authority === 'first_party') return INTERNAL_QUOTAS[metric];
  const [{ additional }] = await executor
    .select({ additional: grantedAdditional })
    .from(searchQuotaGrants)
    .where(activeGrants(subject.accountId, metric, now));
  return SANDBOX_QUOTAS[metric] + additional;
}

/** The staff grants that add to an account's `metric` at `now`. */
function activeGrants(accountId: string, metric: QuotaMetric, now: Date): SQL | undefined {
  return and(
    eq(searchQuotaGrants.ownerAccountId, accountId),
    eq(searchQuotaGrants.metric, metric),
    lte(searchQuotaGrants.startsAt, now),
    or(isNull(searchQuotaGrants.expiresAt), gt(searchQuotaGrants.expiresAt, now)),
  );
}

/** What those grants add, over the rows {@link activeGrants} selects. */
const grantedAdditional = sql<number>`coalesce(sum(${searchQuotaGrants.additionalLimit}), 0)::int`;

export async function consumeUsage(input: {
  principal: QuotaPrincipal;
  operation: BillableOperation;
  idempotencyKey?: string;
  quantity?: number;
  now?: Date;
}): Promise<{ accepted: boolean; duplicate: boolean; limit?: number; used?: number }> {
  const quantity = input.quantity ?? 1;
  const now = input.now ?? new Date();
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${input.principal.accountId}:${input.operation}:${periodStart.toISOString()}`}, 0))`,
    );
    if (input.idempotencyKey) {
      const [existing] = await tx
        .select({ id: searchUsageEvents.id })
        .from(searchUsageEvents)
        .where(
          and(
            eq(searchUsageEvents.ownerAccountId, input.principal.accountId),
            eq(searchUsageEvents.operation, input.operation),
            eq(searchUsageEvents.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) return { accepted: true, duplicate: true };
    }
    const metric = operationMetric[input.operation];
    let limit: number | undefined;
    let used: number | undefined;
    if (metric) {
      limit = await effectiveQuota(tx, input.principal, metric, now);
      // The period's total is the rollup this transaction maintains below,
      // under the same lock — never a sum over the events, which grows with
      // every call (~350k a month for one internal caller, 20k buffers each).
      const [current] = await tx
        .select({ quantity: sql<number>`coalesce(sum(${searchUsageRollups.quantity}), 0)::int` })
        .from(searchUsageRollups)
        .where(
          and(
            eq(searchUsageRollups.ownerAccountId, input.principal.accountId),
            eq(searchUsageRollups.operation, input.operation),
            eq(searchUsageRollups.periodStart, periodStart),
          ),
        );
      used = current.quantity;
      if (used + quantity > limit) return { accepted: false, duplicate: false, limit, used };
      // Metered for every caller; only an external one is ever refused.
      if (!Number.isFinite(limit)) limit = undefined;
    }
    await tx.insert(searchUsageEvents).values({
      id: crypto.randomUUID(),
      ownerAccountId: input.principal.accountId,
      applicationId: applicationLedgerKey(input.principal),
      credentialId: input.principal.credentialId,
      callerKind: input.principal.kind ?? 'legacy',
      operation: input.operation,
      idempotencyKey: input.idempotencyKey,
      quantity,
      occurredAt: now,
    });
    await tx
      .insert(searchUsageRollups)
      .values({
        ownerAccountId: input.principal.accountId,
        applicationId: applicationLedgerKey(input.principal),
        credentialId: input.principal.credentialId ?? '',
        operation: input.operation,
        periodStart,
        periodEnd,
        quantity,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          searchUsageRollups.ownerAccountId,
          searchUsageRollups.applicationId,
          searchUsageRollups.credentialId,
          searchUsageRollups.operation,
          searchUsageRollups.periodStart,
        ],
        set: {
          quantity: sql`${searchUsageRollups.quantity} + ${quantity}`,
          periodEnd,
          updatedAt: now,
        },
      });
    return {
      accepted: true,
      duplicate: false,
      limit,
      used: used === undefined ? undefined : used + quantity,
    };
  });
}

/**
 * The per-minute request ceiling: one bucket per application (or account) and
 * one per credential, both admitted or neither, each counted once on admission.
 *
 * Every request of one caller counts into the same rows, so its requests take
 * turns: the advisory locks serialise them, and each waits for the one before
 * it to commit. What a burst costs is how long each request holds the locks.
 * Sent through drizzle, every statement was unprepared, which postgres.js sends
 * as two round trips when it has parameters, one after another: the locks were
 * held for about eleven round trips (fifteen for an external caller, whose
 * grants are read too), and a burst of one Oxy caller's requests queued for up
 * to two seconds (production, 2026-11-30: `pg_advisory_xact_lock` averaged
 * 9 ms and peaked at 1.7 s; `GET /v1/documents/:id` p90 1.1 s, p50 72 ms).
 *
 * Now the decision and both counts are one statement ({@link admitAndCount}),
 * sent prepared and pipelined behind the two locks in a single write. Under
 * the locks a request spends that statement's run plus one round trip for its
 * COMMIT, and the whole call is three round trips (BEGIN, the three
 * statements, COMMIT) instead of fourteen.
 *
 * The decision is exactly the one made before: the same locks, taken in the
 * same order and held to the end of the transaction; the buckets and the
 * grants read by a statement that starts only once both locks are held (in READ
 * COMMITTED a statement's snapshot is taken when it starts, so it sees the
 * commit of whoever held them last); admitted only while every bucket is under
 * its limit; and every bucket counted, or none.
 */
export async function consumeRequestRate(
  principal: QuotaPrincipal,
  now = new Date(),
): Promise<{ accepted: boolean; retryAfterSeconds?: number }> {
  const bucketStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const expiresAt = new Date(bucketStart.getTime() + 120_000);
  const dimensions = [
    {
      dimension: principal.applicationId ? ('application' as const) : ('account' as const),
      id: principal.applicationId ?? principal.accountId,
      metric: 'requests_minute_application' as const,
    },
    ...(principal.credentialId
      ? [
          {
            dimension: 'credential' as const,
            id: principal.credentialId,
            metric: 'requests_minute_credential' as const,
          },
        ]
      : []),
  ];
  const statements = [
    ...dimensions.map(
      (item) =>
        sql`select pg_advisory_xact_lock(hashtextextended(${`${item.dimension}:${item.id}:${bucketStart.toISOString()}`}, 0))`,
    ),
    admitAndCount(
      dimensions.map((item) => ({ ...item, limit: minuteLimit(principal, item.metric, now) })),
      bucketStart,
      expiresAt,
    ),
  ].map((statement) => dialect.sqlToQuery(statement));
  const accepted = await getSqlClient().begin(async (tx) => {
    // Made together, in this order: postgres.js writes a transaction's queries
    // to its connection as they are made, so the server receives them at once
    // and runs them in turn. Prepared, each costs one round trip once its
    // connection has seen it, and none waits for the one before to come back.
    const results = await Promise.all(
      statements.map(({ sql: text, params }) =>
        tx.unsafe(text, params as postgres.ParameterOrJSON<never>[], { prepare: true }),
      ),
    );
    const [decision] = results[results.length - 1] as unknown as { accepted: boolean }[];
    return decision.accepted;
  });
  if (accepted) return { accepted: true };
  return {
    accepted: false,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((bucketStart.getTime() + 60_000 - now.getTime()) / 1000),
    ),
  };
}

/** Renders the request-rate statements exactly as drizzle would send them. */
const dialect = new PgDialect({ casing: DATABASE_CASING });

/**
 * A minute ceiling as SQL: a constant for one of Oxy's own applications, and
 * the sandbox plus the account's active grants for anyone else, read by the
 * same predicate {@link effectiveQuota} uses. `null` is no ceiling at all.
 */
function minuteLimit(principal: QuotaPrincipal, metric: QuotaMetric, now: Date): SQL | null {
  if (principal.authority === 'first_party') {
    const limit = INTERNAL_QUOTAS[metric];
    return Number.isFinite(limit) ? sql`${limit}::bigint` : null;
  }
  return sql`(${SANDBOX_QUOTAS[metric]}::bigint + (select ${grantedAdditional} from ${searchQuotaGrants} where ${activeGrants(principal.accountId, metric, now)}))`;
}

/**
 * One statement that decides and counts: admitted when every bucket is under
 * its limit (a missing bucket holds 0), and then each bucket is created or
 * incremented, in order. A data-modifying CTE always runs, so nothing is
 * written when the decision is no.
 */
function admitAndCount(
  buckets: readonly {
    dimension: 'application' | 'account' | 'credential';
    id: string;
    limit: SQL | null;
  }[],
  bucketStart: Date,
  expiresAt: Date,
): SQL {
  const table = searchRateLimitBuckets;
  const underLimit = sql.join(
    buckets.map(({ dimension, id, limit }) =>
      limit === null
        ? sql`true`
        : sql`coalesce((select ${table.quantity} from ${table} where ${and(
            eq(table.dimension, dimension),
            eq(table.dimensionId, id),
            eq(table.bucketStart, bucketStart),
          )}), 0) < ${limit}`,
    ),
    sql` and `,
  );
  const rows = sql.join(
    buckets.map(
      ({ dimension, id }, order) => sql`(${order}::int, ${dimension}::text, ${id}::text)`,
    ),
    sql`, `,
  );
  return sql`with decision as (select (${underLimit}) as accepted),
    counted as (
      insert into ${table} (dimension, dimension_id, bucket_start, quantity, expires_at)
      select wanted.dimension, wanted.dimension_id, ${bucketStart.toISOString()}::timestamptz, 1, ${expiresAt.toISOString()}::timestamptz
      from (values ${rows}) as wanted (position, dimension, dimension_id)
      where (select accepted from decision)
      order by wanted.position
      on conflict (dimension, dimension_id, bucket_start)
      do update set quantity = ${table}.quantity + 1, expires_at = excluded.expires_at
    )
    select accepted from decision`;
}
