import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../../db/index.js';
import { jobPostings, searchDocuments } from '../../../db/schema/index.js';
import { extractJobPostings } from '../extract.js';
import {
  JOB_FEED_STALE_AFTER_DAYS,
  JOB_STALE_AFTER_DAYS,
  reactivationCandidatesSql,
  staleJobPredicate,
  sweepJobLifecycle,
} from '../lifecycle.js';
import { projectJobPostings } from '../projection.js';

/**
 * The lifecycle sweep's reactivation step selects its rows as three disjoint
 * arms (`reactivationCandidatesSql`) instead of one predicate, so that indexes
 * can serve it. This pins that the arms select EXACTLY the rows the single
 * predicate did, over every combination either distinguishes, and that a full
 * sweep leaves every listing with the status the previous sweep left it with.
 */

const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
const suite = databaseUrl ? describe : describe.skip;

const now = new Date();
const daysAgo = (count: number) => new Date(now.getTime() - count * 24 * 60 * 60 * 1000);
const daysAhead = (count: number) => new Date(now.getTime() + count * 24 * 60 * 60 * 1000);
const documentIds: string[] = [];
/** Per run, so a run that died before its cleanup cannot collide with the next. */
const runKey = crypto.randomUUID().slice(0, 8);
const shapeOf = new Map<string, Shape>();

/** The reactivation predicate as it was written before the arms, verbatim. */
function singlePredicate() {
  const window = (operator: '>=', days: number) =>
    sql`${jobPostings.lastSeenAt} ${sql.raw(operator)} now() - interval '${sql.raw(String(days))} days'`;
  return sql`${jobPostings.status} in ('expired', 'stale')
    and ${jobPostings.closedAt} is null
    and (${jobPostings.validThrough} is null or ${jobPostings.validThrough} > now())
    and (${jobPostings.validThrough} is not null or (
      (${jobPostings.sourceType} = 'feed' and ${window('>=', JOB_FEED_STALE_AFTER_DAYS)})
      or (${jobPostings.sourceType} <> 'feed' and ${window('>=', JOB_STALE_AFTER_DAYS)})
    ))`;
}

interface Shape {
  status: 'active' | 'expired' | 'stale';
  closed: boolean;
  expiry: 'none' | 'past' | 'future';
  seenDaysAgo: number;
  sourceType: 'web' | 'feed' | 'verified_site' | 'first_party';
}

/** Every combination the two forms could disagree on, including both window edges. */
function shapes(): Shape[] {
  const out: Shape[] = [];
  for (const status of ['active', 'expired', 'stale'] as const)
    for (const closed of [false, true])
      for (const expiry of ['none', 'past', 'future'] as const)
        for (const seenDaysAgo of [
          1,
          JOB_FEED_STALE_AFTER_DAYS - 1,
          JOB_FEED_STALE_AFTER_DAYS + 1,
          JOB_STALE_AFTER_DAYS - 1,
          JOB_STALE_AFTER_DAYS + 1,
        ])
          for (const sourceType of ['web', 'feed', 'verified_site', 'first_party'] as const)
            out.push({ status, closed, expiry, seenDaysAgo, sourceType });
  return out;
}

async function seed(index: number, shape: Shape): Promise<string> {
  const database = getDb();
  const url = `https://reactivation-${runKey}-${index}.example/careers/role-${index}`;
  const posting = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: `Role ${index}`,
    description: `A role used by the reactivation equivalence suite, number ${index}.`,
    hiringOrganization: { '@type': 'Organization', name: `Employer ${index}` },
  };
  const [document] = await database
    .insert(searchDocuments)
    .values({
      id: crypto.randomUUID(),
      requestedUrl: url,
      canonicalUrl: url,
      status: 'indexed',
      documentType: 'job',
      title: posting.title,
      mainContent: posting.description,
      structuredData: [posting],
      indexedAt: now,
    })
    .returning();
  documentIds.push(document.id);
  await projectJobPostings(database, {
    documentId: document.id,
    documentStatus: 'indexed',
    postings: extractJobPostings([posting], url, now.toISOString()),
    sourceType: shape.sourceType === 'feed' ? 'web' : shape.sourceType,
    observedAt: now,
  });
  shapeOf.set(document.id, shape);
  await applyShape(document.id, shape);
  return document.id;
}

/** The projection decides status from the posting; set the shape explicitly. */
async function applyShape(documentId: string, shape: Shape): Promise<void> {
  await getDb()
    .update(jobPostings)
    .set({
      status: shape.status,
      sourceType: shape.sourceType,
      closedAt: shape.closed ? daysAgo(2) : null,
      validThrough:
        shape.expiry === 'none' ? null : shape.expiry === 'past' ? daysAgo(3) : daysAhead(30),
      lastSeenAt: daysAgo(shape.seenDaysAgo),
    })
    .where(eq(jobPostings.documentId, documentId));
}

async function resetShapes(): Promise<void> {
  for (const [documentId, shape] of shapeOf) await applyShape(documentId, shape);
}

/** `sweepJobLifecycle` as it was before the arms: its four statements, verbatim. */
async function previousSweep(): Promise<void> {
  const database = getDb();
  await database.execute(sql`
    update ${jobPostings} set status = 'removed', updated_at = now()
    from ${searchDocuments}
    where ${searchDocuments.id} = ${jobPostings.documentId}
      and ${searchDocuments.status} in ('removed', 'blocked')
      and ${jobPostings.status} <> 'removed'
    returning ${jobPostings.id} as id`);
  await database.execute(sql`
    update ${jobPostings} set status = 'expired', updated_at = now()
    where ${jobPostings.status} = 'active'
      and ${jobPostings.validThrough} is not null
      and ${jobPostings.validThrough} <= now()
    returning ${jobPostings.id} as id`);
  await database.execute(sql`
    update ${jobPostings} set status = 'stale', updated_at = now()
    where ${staleJobPredicate()}
    returning ${jobPostings.id} as id`);
  await database.execute(sql`
    update ${jobPostings} set status = 'active', updated_at = now()
    where ${singlePredicate()}
    returning ${jobPostings.id} as id`);
}

async function statuses(): Promise<Record<string, string>> {
  const rows = await getDb()
    .select({ id: jobPostings.id, status: jobPostings.status })
    .from(jobPostings)
    .where(inArray(jobPostings.documentId, documentIds));
  return Object.fromEntries(rows.map((row) => [row.id, row.status]));
}

async function idsWhere(where: ReturnType<typeof sql>): Promise<string[]> {
  const rows = await getDb()
    .select({ id: jobPostings.id })
    .from(jobPostings)
    .where(and(where, inArray(jobPostings.documentId, documentIds)));
  return rows.map((row) => row.id).sort();
}

suite('job reactivation arms', () => {
  // 360 listings, each a document and a projection: well past the 10 s default.
  beforeAll(async () => {
    connectPostgres(databaseUrl);
    for (const [index, shape] of shapes().entries()) await seed(index, shape);
  }, 120_000);

  afterAll(async () => {
    if (documentIds.length > 0) {
      await getDb().delete(searchDocuments).where(inArray(searchDocuments.id, documentIds));
    }
    await closePostgres();
  });

  it('selects exactly the rows the single predicate selected', async () => {
    const expected = await idsWhere(singlePredicate());
    const actual = await idsWhere(sql`${jobPostings.id} in (${reactivationCandidatesSql()})`);

    expect(actual).toEqual(expected);
    // Not vacuous: every arm contributes, and most shapes are excluded.
    expect(expected.length).toBeGreaterThanOrEqual(6);
    expect(expected.length).toBeLessThan(shapes().length);
  });

  it('never selects a row twice: the arms are disjoint', async () => {
    const rows = await getDb().execute<{ id: string }>(reactivationCandidatesSql());
    const ids = rows.map((row) => row.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('leaves every listing with the status the previous sweep left it with', {
    timeout: 120_000,
  }, async () => {
    await resetShapes();
    await previousSweep();
    const expected = await statuses();

    await resetShapes();
    const sweep = await sweepJobLifecycle();
    const actual = await statuses();

    expect(actual).toEqual(expected);
    expect(Object.keys(actual)).toHaveLength(shapes().length);
    expect(sweep.reactivated).toBeGreaterThan(0);
    // The sweep changed something, so the comparison is not of two no-ops.
    expect(Object.values(actual).filter((status) => status === 'active').length).toBeGreaterThan(0);
  });
});
