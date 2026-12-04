import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../../db/index.js';
import { jobPostings, searchDocuments } from '../../../db/schema/index.js';
import { jobSearchSchema, listingClauses } from '../service.js';

/**
 * The employer filter must be answered from indexes. Without them a browse for
 * one employer read every active listing and was cancelled at the search's
 * statement bound (OxyHQ/Clarity#280).
 */
const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
const suite = databaseUrl ? describe : describe.skip;

const run = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
let documentId = '';

suite('the job search employer filter on Postgres', () => {
  beforeAll(async () => {
    connectPostgres(databaseUrl);
    const url = `https://employer-filter.example/${run}`;
    const [document] = await getDb()
      .insert(searchDocuments)
      .values({
        id: crypto.randomUUID(),
        requestedUrl: url,
        canonicalUrl: url,
        status: 'indexed',
        documentType: 'job',
      })
      .returning();
    documentId = document.id;
    // Many other employers, and one listing of the employer asked for.
    await getDb().execute(sql`
      insert into clarity_job_postings
        (id, document_id, source_key, canonical_url, title, normalized_title, employer_name, source_domain)
      select ${run} || n, ${documentId}, 'k' || n, ${url} || '/' || n, 'Role', 'role',
        case when n = 0 then ${`Wanted ${run}`} else 'Other ' || (n % 500) end,
        'employer-filter.example'
      from generate_series(0, 20000) as n`);
    await getDb().execute(sql`analyze clarity_job_postings`);
  });

  afterAll(async () => {
    await getDb().delete(jobPostings).where(eq(jobPostings.documentId, documentId));
    await getDb().delete(searchDocuments).where(eq(searchDocuments.id, documentId));
    await closePostgres();
  });

  it('reads one employer from the name and domain indexes, in any case', async () => {
    const input = jobSearchSchema.parse({
      employers: [`WANTED ${run}`],
      sourceDomains: ['employer-filter.example'],
    });
    const where = and(...listingClauses(input));

    const plan = await getDb().execute<{ 'QUERY PLAN': string }>(
      sql`explain select ${jobPostings.id} from ${jobPostings} where ${where}`,
    );
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain('clarity_job_postings_employer_name_idx');
    expect(text).toContain('clarity_job_postings_employer_domain_idx');

    const rows = await getDb().select({ id: jobPostings.id }).from(jobPostings).where(where);
    expect(rows).toEqual([{ id: `${run}0` }]);
  });
});
