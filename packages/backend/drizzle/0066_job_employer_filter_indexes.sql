-- oxy:deploy-phase=pre
-- A job search filtered by employer and source domain, with no query, hit the
-- 10 s statement bound more often than not (OxyHQ/Clarity#280). Neither arm of
-- the employer filter (`lower(employer_name)` or `employer_domain`) had an
-- index, and the source-domain suffix match cannot use one, so the browse read
-- every active listing: measured on production 2026-12-04, 1,093,545 rows and
-- ~905k blocks (7.8 s) to return none.
--
-- clarity_job_postings is written by every crawl and feed poll, so both were
-- built CONCURRENTLY out of band first, under the same names and definitions,
-- and these statements pass over them:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "clarity_job_postings_employer_name_idx" ON "clarity_job_postings" USING btree (lower("employer_name"));
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "clarity_job_postings_employer_domain_idx" ON "clarity_job_postings" USING btree ("employer_domain") WHERE "clarity_job_postings"."employer_domain" is not null;
--   ANALYZE "clarity_job_postings";
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS skips;
-- check pg_index.indisvalid before deploying.
CREATE INDEX IF NOT EXISTS "clarity_job_postings_employer_name_idx" ON "clarity_job_postings" USING btree (lower("employer_name"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarity_job_postings_employer_domain_idx" ON "clarity_job_postings" USING btree ("employer_domain") WHERE "clarity_job_postings"."employer_domain" is not null;
