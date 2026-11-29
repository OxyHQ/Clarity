/**
 * Job lifecycle policy.
 *
 * Listings disappear far faster than ordinary web documents, so Clarity treats
 * absence as a signal. A listing leaves the default active corpus when the
 * source said it would (`validThrough`), when the source withdrew it (404/410,
 * the page no longer carries a `JobPosting`, or a first-party close), when its
 * document is removed, or when it simply stops being re-observed.
 *
 * The stored `status` is swept periodically so counters stay honest, and the
 * same policy is re-evaluated at query time so a listing can never surface as
 * active between two sweeps.
 */
import { sql, type SQL } from 'drizzle-orm';

import type { JobLifecycleStatus } from '@clarity/shared-types';

import { getDb } from '../../db/index.js';
import { jobPostings, searchDocuments } from '../../db/schema/index.js';

/**
 * How long a listing with no declared `validThrough` stays in the active
 * corpus after it was last observed. Chosen to outlive a normal recrawl cycle
 * by a wide margin while keeping abandoned listings out of default results.
 */
export const JOB_STALE_AFTER_DAYS = 45;

/**
 * The same window for a listing that arrived by feed. A feed is polled every
 * few hours, so a listing it stopped delivering for two weeks is gone in all
 * but name; sources that prove absence outright close it sooner
 * (search/jobs/feeds/presence.ts).
 */
export const JOB_FEED_STALE_AFTER_DAYS = 14;

/** A listing with no active posting and no sighting for this long is deleted with its document. */
export const JOB_RETENTION_DAYS = 90;

/** The staleness window, in days, for a listing's source type. */
export function staleAfterDays(sourceType: string | null | undefined): number {
  return sourceType === 'feed' ? JOB_FEED_STALE_AFTER_DAYS : JOB_STALE_AFTER_DAYS;
}

/**
 * SQL comparing `last_seen_at` with the same window, per row: `operator` is
 * how `last_seen_at` relates to the row's cutoff (`<` stale, `>`/`>=` fresh).
 *
 * One branch per source type, each a constant cutoff, so every branch is a
 * range on `(status, last_seen_at)`. A per-row `case` interval cannot bound an
 * index, which made the stale sweep a sequential scan of the whole table
 * (245k buffers, 4.7 s in production, every 15 minutes) to find nothing.
 */
function lastSeenAgainstWindow(operator: '<' | '>' | '>='): SQL {
  const compare = sql.raw(operator);
  const cutoff = (days: number) => sql`now() - interval '${sql.raw(String(days))} days'`;
  return sql`(
    (${jobPostings.sourceType} = 'feed' and ${jobPostings.lastSeenAt} ${compare} ${cutoff(JOB_FEED_STALE_AFTER_DAYS)})
    or (${jobPostings.sourceType} <> 'feed' and ${jobPostings.lastSeenAt} ${compare} ${cutoff(JOB_STALE_AFTER_DAYS)})
  )`;
}

/** An active listing with no declared expiry that has outlived its staleness window. */
export function staleJobPredicate(): SQL {
  return sql`(
    ${jobPostings.status} = 'active'
    and ${jobPostings.validThrough} is null
    and ${lastSeenAgainstWindow('<')}
  )`;
}

/** Target recrawl cadence for a listing that is still active. */
export const JOB_RECRAWL_INTERVAL_SECONDS = 86_400;

/** Reasons Clarity records when a source withdraws a listing. */
export const JOB_CLOSURE_REASONS = [
  'http_gone',
  'posting_absent',
  'source_closed',
  'document_removed',
] as const;
export type JobClosureReason = (typeof JOB_CLOSURE_REASONS)[number];

export function jobLifecycleStatus(input: {
  validThrough?: Date | null;
  lastSeenAt: Date;
  closedAt?: Date | null;
  documentStatus?: string | null;
  sourceType?: string | null;
  now?: Date;
}): JobLifecycleStatus {
  const now = input.now ?? new Date();
  if (input.documentStatus === 'removed' || input.documentStatus === 'blocked') return 'removed';
  if (input.closedAt) return 'closed';
  if (input.validThrough)
    return input.validThrough.getTime() <= now.getTime() ? 'expired' : 'active';
  const staleAfterMs = staleAfterDays(input.sourceType) * 24 * 60 * 60 * 1000;
  return now.getTime() - input.lastSeenAt.getTime() > staleAfterMs ? 'stale' : 'active';
}

/**
 * Query-time guard applied on top of the stored status, so an expiry that
 * happened since the last sweep still removes the listing from active results.
 */
export function activeJobPredicate(): SQL {
  return sql`(
    ${jobPostings.status} = 'active'
    and ${jobPostings.closedAt} is null
    and (${jobPostings.validThrough} is null or ${jobPostings.validThrough} > now())
    and (${jobPostings.validThrough} is not null or ${lastSeenAgainstWindow('>')})
  )`;
}

/**
 * The listings the sweep moves back to `active`: expired or stale, not closed,
 * and no longer past their expiry or out of their staleness window — that is,
 *
 *   status in ('expired', 'stale') and closed_at is null
 *   and (valid_through is null or valid_through > now())
 *   and (valid_through is not null or <seen within its window>)
 *
 * written as its three DISJOINT arms, which together select exactly those rows:
 *
 *   1. a declared expiry still in the future (`valid_through > now()`), served
 *      by `clarity_job_postings_valid_through_idx`;
 *   2. no declared expiry, a feed listing seen within the feed window;
 *   3. no declared expiry, any other listing seen within the general window.
 *
 * Arms 2 and 3 are ranges on `clarity_job_postings_reactivation_idx`
 * (`source_type, last_seen_at`, partial on expired/stale, open, no expiry), so
 * each reads only the listings that actually qualify. Written as the single
 * predicate above, the planner could only use `status`: on production
 * (2026-11-29) every run read all ~1.17M expired and stale rows — 613k blocks,
 * 41 s — to reactivate none.
 *
 * Arm 3 spells "not a feed" as two ranges (`< 'feed'`, `> 'feed'`), which is
 * `<> 'feed'` for every non-null value (and, like `<>`, never matches NULL),
 * so a btree can serve it. The predicates are literal SQL, never bind
 * parameters, because a partial index is usable only when the planner can prove
 * the query's predicate implies the index's.
 */
export function reactivationCandidatesSql(): SQL {
  const reactivatable = sql`${jobPostings.status} in ('expired', 'stale') and ${jobPostings.closedAt} is null`;
  const withinWindow = (days: number) =>
    sql`${jobPostings.lastSeenAt} >= now() - interval '${sql.raw(String(days))} days'`;
  return sql`
    select ${jobPostings.id} from ${jobPostings}
    where ${reactivatable} and ${jobPostings.validThrough} > now()
    union all
    select ${jobPostings.id} from ${jobPostings}
    where ${reactivatable} and ${jobPostings.validThrough} is null
      and ${jobPostings.sourceType} = 'feed' and ${withinWindow(JOB_FEED_STALE_AFTER_DAYS)}
    union all
    select ${jobPostings.id} from ${jobPostings}
    where ${reactivatable} and ${jobPostings.validThrough} is null
      and (${jobPostings.sourceType} < 'feed' or ${jobPostings.sourceType} > 'feed')
      and ${withinWindow(JOB_STALE_AFTER_DAYS)}`;
}

export interface JobLifecycleSweep {
  expired: number;
  stale: number;
  removed: number;
  reactivated: number;
}

/** Reconciles stored statuses with the policy above. Safe to run repeatedly. */
export async function sweepJobLifecycle(): Promise<JobLifecycleSweep> {
  const database = getDb();

  const removed = await database.execute<{ id: string }>(sql`
    update ${jobPostings} set status = 'removed', updated_at = now()
    from ${searchDocuments}
    where ${searchDocuments.id} = ${jobPostings.documentId}
      and ${searchDocuments.status} in ('removed', 'blocked')
      and ${jobPostings.status} <> 'removed'
    returning ${jobPostings.id} as id`);

  const expired = await database.execute<{ id: string }>(sql`
    update ${jobPostings} set status = 'expired', updated_at = now()
    where ${jobPostings.status} = 'active'
      and ${jobPostings.validThrough} is not null
      and ${jobPostings.validThrough} <= now()
    returning ${jobPostings.id} as id`);

  const stale = await database.execute<{ id: string }>(sql`
    update ${jobPostings} set status = 'stale', updated_at = now()
    where ${staleJobPredicate()}
    returning ${jobPostings.id} as id`);

  const reactivated = await database.execute<{ id: string }>(sql`
    update ${jobPostings} set status = 'active', updated_at = now()
    where ${jobPostings.id} in (${reactivationCandidatesSql()})
    returning ${jobPostings.id} as id`);

  return {
    expired: expired.length,
    stale: stale.length,
    removed: removed.length,
    reactivated: reactivated.length,
  };
}
