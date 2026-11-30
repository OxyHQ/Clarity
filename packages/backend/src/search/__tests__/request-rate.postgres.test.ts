import { and, eq, inArray, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../db/index.js';
import { searchQuotaGrants, searchRateLimitBuckets } from '../../db/schema/index.js';
import {
  consumeRequestRate,
  effectiveQuota,
  INTERNAL_QUOTAS,
  type QuotaPrincipal,
  SANDBOX_QUOTAS,
} from '../quotas.js';

/**
 * `consumeRequestRate` decides in one statement pipelined behind its advisory
 * locks. These prove it decides and counts exactly as the statement-at-a-time
 * version it replaced, kept here verbatim as {@link legacyConsumeRequestRate}:
 * the same sequence of answers and the same buckets, alone and under
 * concurrency, and that the decision still reads only after both locks are held.
 */
const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
const suite = databaseUrl ? describe : describe.skip;
const run = crypto.randomUUID();
const touched = new Set<string>();

/** The implementation before this change, for comparison. */
async function legacyConsumeRequestRate(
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
  return getDb().transaction(async (tx) => {
    for (const item of dimensions) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${item.dimension}:${item.id}:${bucketStart.toISOString()}`}, 0))`,
      );
    }
    for (const item of dimensions) {
      const limit = await effectiveQuota(tx, principal, item.metric, now);
      const [bucket] = await tx
        .select({ quantity: searchRateLimitBuckets.quantity })
        .from(searchRateLimitBuckets)
        .where(
          and(
            eq(searchRateLimitBuckets.dimension, item.dimension),
            eq(searchRateLimitBuckets.dimensionId, item.id),
            eq(searchRateLimitBuckets.bucketStart, bucketStart),
          ),
        )
        .limit(1);
      if ((bucket?.quantity ?? 0) >= limit)
        return {
          accepted: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((bucketStart.getTime() + 60_000 - now.getTime()) / 1000),
          ),
        };
    }
    for (const item of dimensions) {
      await tx
        .insert(searchRateLimitBuckets)
        .values({
          dimension: item.dimension,
          dimensionId: item.id,
          bucketStart,
          quantity: 1,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: [
            searchRateLimitBuckets.dimension,
            searchRateLimitBuckets.dimensionId,
            searchRateLimitBuckets.bucketStart,
          ],
          set: { quantity: sql`${searchRateLimitBuckets.quantity} + 1`, expiresAt },
        });
    }
    return { accepted: true };
  });
}

type Implementation = typeof consumeRequestRate;
const implementations: [string, Implementation][] = [
  ['legacy', legacyConsumeRequestRate],
  ['current', consumeRequestRate],
];

/** A caller of its own, so the two implementations never share a bucket. */
function caller(
  name: string,
  shape: Partial<QuotaPrincipal> & { credential?: boolean } = {},
): QuotaPrincipal {
  const { credential = true, ...rest } = shape;
  const principal: QuotaPrincipal = {
    accountId: `${run}-${name}-account`,
    applicationId: `${run}-${name}-app`,
    ...(credential ? { credentialId: `${run}-${name}-credential` } : {}),
    ...rest,
  };
  for (const id of [principal.accountId, principal.applicationId, principal.credentialId])
    if (id) touched.add(id);
  return principal;
}

/** Every bucket of a caller, as `dimension:quantity:expiry` (ids differ by caller). */
async function bucketsOf(principal: QuotaPrincipal): Promise<string[]> {
  const ids = [principal.accountId, principal.applicationId, principal.credentialId].filter(
    (id): id is string => typeof id === 'string',
  );
  const rows = await getDb()
    .select()
    .from(searchRateLimitBuckets)
    .where(inArray(searchRateLimitBuckets.dimensionId, ids));
  return rows
    .map(
      (row) =>
        `${row.dimension}:${row.bucketStart.toISOString()}:${row.quantity}:${row.expiresAt.toISOString()}`,
    )
    .sort();
}

async function seed(
  principal: QuotaPrincipal,
  dimension: 'application' | 'account' | 'credential',
  quantity: number,
  now: Date,
): Promise<void> {
  const bucketStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const id =
    dimension === 'credential'
      ? principal.credentialId
      : dimension === 'application'
        ? principal.applicationId
        : principal.accountId;
  if (!id) throw new Error(`no ${dimension} id`);
  await getDb()
    .insert(searchRateLimitBuckets)
    .values({
      dimension,
      dimensionId: id,
      bucketStart,
      quantity,
      expiresAt: new Date(bucketStart.getTime() + 120_000),
    });
}

async function grant(
  principal: QuotaPrincipal,
  metric: 'requests_minute_credential' | 'requests_minute_application',
  additionalLimit: number,
  window: { startsAt: Date; expiresAt?: Date },
): Promise<void> {
  await getDb()
    .insert(searchQuotaGrants)
    .values({
      id: crypto.randomUUID(),
      ownerAccountId: principal.accountId,
      metric,
      additionalLimit,
      reason: 'test',
      grantedBy: 'test',
      ...window,
    });
}

/** Runs `scenario` once per implementation and expects identical answers and buckets. */
async function sameAsLegacy(
  name: string,
  scenario: (
    consume: Implementation,
    principal: (shape?: Partial<QuotaPrincipal> & { credential?: boolean }) => QuotaPrincipal,
  ) => Promise<unknown[]>,
): Promise<unknown[]> {
  const outcomes: { answers: unknown[]; buckets: string[][] }[] = [];
  for (const [label, consume] of implementations) {
    const used: QuotaPrincipal[] = [];
    const answers = await scenario(consume, (shape) => {
      const principal = caller(`${name}-${label}-${used.length}`, shape);
      used.push(principal);
      return principal;
    });
    outcomes.push({ answers, buckets: await Promise.all(used.map(bucketsOf)) });
  }
  expect(outcomes[1]).toEqual(outcomes[0]);
  return outcomes[1].answers;
}

suite('the request-rate decision on PostgreSQL', () => {
  beforeAll(() => {
    if (new URL(databaseUrl).pathname.slice(1) !== 'clarity_ci')
      throw new Error('integration tests require database clarity_ci');
    connectPostgres(databaseUrl);
  });

  afterAll(async () => {
    const client = postgres(databaseUrl, { max: 1 });
    await client`delete from clarity_search_rate_limit_buckets where dimension_id in ${client([...touched])}`;
    await client`delete from clarity_search_quota_grants where owner_account_id in ${client([...touched])}`;
    await client.end();
    await closePostgres();
  });

  it('admits an external credential up to its minute ceiling, then refuses with the same retry', async () => {
    const now = new Date('2026-11-30T10:15:12.500Z');
    const answers = await sameAsLegacy('external', async (consume, principal) => {
      const who = principal();
      const results = [];
      for (let request = 0; request < SANDBOX_QUOTAS.requests_minute_credential + 2; request += 1)
        results.push(await consume(who, now));
      // The next minute is a new bucket.
      results.push(await consume(who, new Date('2026-11-30T10:16:00.000Z')));
      return results;
    });
    expect(answers.filter((answer) => (answer as { accepted: boolean }).accepted)).toHaveLength(
      SANDBOX_QUOTAS.requests_minute_credential + 1,
    );
    expect(answers[SANDBOX_QUOTAS.requests_minute_credential]).toEqual({
      accepted: false,
      retryAfterSeconds: 48,
    });
  });

  it('adds only active grants to the ceiling', async () => {
    const now = new Date('2026-11-30T11:00:30.000Z');
    await sameAsLegacy('grants', async (consume, principal) => {
      const who = principal();
      await grant(who, 'requests_minute_credential', 3, { startsAt: new Date(now.getTime() - 1) });
      await grant(who, 'requests_minute_credential', 1, { startsAt: now });
      await grant(who, 'requests_minute_credential', 100, {
        startsAt: new Date(now.getTime() - 60_000),
        expiresAt: now,
      });
      await grant(who, 'requests_minute_credential', 100, {
        startsAt: new Date(now.getTime() + 1),
      });
      await seed(who, 'credential', SANDBOX_QUOTAS.requests_minute_credential, now);
      await seed(who, 'application', 1, now);
      const results = [];
      for (let request = 0; request < 5; request += 1) results.push(await consume(who, now));
      return results;
    });
  });

  it('refuses when either bucket is full and then counts neither', async () => {
    const now = new Date('2026-11-30T12:00:59.999Z');
    await sameAsLegacy('either-full', async (consume, principal) => {
      const applicationFull = principal();
      await seed(applicationFull, 'application', SANDBOX_QUOTAS.requests_minute_application, now);
      await seed(applicationFull, 'credential', 5, now);
      const credentialFull = principal();
      await seed(credentialFull, 'credential', SANDBOX_QUOTAS.requests_minute_credential, now);
      return [await consume(applicationFull, now), await consume(credentialFull, now)];
    });
  });

  it('keys a caller with no application or credential by its account', async () => {
    const now = new Date('2026-11-30T13:00:00.000Z');
    await sameAsLegacy('account', async (consume, principal) => {
      const session = principal({ applicationId: null, credential: false });
      await seed(session, 'account', SANDBOX_QUOTAS.requests_minute_application - 1, now);
      return [await consume(session, now), await consume(session, now)];
    });
  });

  it("holds one of Oxy's own applications to the internal ceilings only", async () => {
    const now = new Date('2026-11-30T14:00:00.000Z');
    await sameAsLegacy('first-party', async (consume, principal) => {
      const own = principal({ authority: 'first_party' });
      // A grant never applies to an own application.
      await grant(own, 'requests_minute_credential', 1_000, { startsAt: new Date(0) });
      await seed(own, 'credential', INTERNAL_QUOTAS.requests_minute_credential - 1, now);
      return [await consume(own, now), await consume(own, now)];
    });
  });

  it('admits exactly the remaining capacity of a concurrent burst, as before', async () => {
    const now = new Date('2026-11-30T15:00:10.000Z');
    const remaining = 25;
    const answers = await sameAsLegacy('burst', async (consume, principal) => {
      const who = principal();
      await seed(who, 'credential', SANDBOX_QUOTAS.requests_minute_credential - remaining, now);
      const results = await Promise.all(Array.from({ length: 60 }, () => consume(who, now)));
      // Order among concurrent requests is the lock's; the counts are what must agree.
      return [results.filter((result) => result.accepted).length];
    });
    expect(answers).toEqual([remaining]);
  });

  it('decides only after both locks are held, so it sees the commit of whoever held them', async () => {
    const now = new Date('2026-11-30T16:00:00.000Z');
    const who = caller('locked');
    const bucketStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
    const holder = postgres(databaseUrl, { max: 1 });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // Another request holds the credential's lock and fills the bucket while
    // this one waits; it commits only after this one has sent its statements.
    const other = holder.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`credential:${who.credentialId}:${bucketStart.toISOString()}`}, 0))`;
      locked();
      await released;
      await tx`insert into clarity_search_rate_limit_buckets (dimension, dimension_id, bucket_start, quantity, expires_at)
        values ('credential', ${who.credentialId as string}, ${bucketStart}, ${SANDBOX_QUOTAS.requests_minute_credential}, ${new Date(bucketStart.getTime() + 120_000)})`;
    });
    await holding;
    const waiting = consumeRequestRate(who, now);
    // Long enough for the pipelined statements to reach the server and block.
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await other;
    await holder.end();
    await expect(waiting).resolves.toEqual({ accepted: false, retryAfterSeconds: 60 });
    expect(await bucketsOf(who)).toEqual([
      `credential:${bucketStart.toISOString()}:${SANDBOX_QUOTAS.requests_minute_credential}:${new Date(bucketStart.getTime() + 120_000).toISOString()}`,
    ]);
  });
});
