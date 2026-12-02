# Search storage

What the search index keeps in Postgres, and why it is no bigger. The shared
instance (`oxy-postgres`) serves every Oxy product, so every byte Clarity stores
is a byte of cache another product loses.

## Measured (production, 2026-10-20)

Clarity's database was 64 GB, ~45% of the shared instance:

| Table | Size | What made it large |
|---|---|---|
| `clarity_search_chunks` | 32 GB | float32 `vector(1024)` embeddings (4.1 KB a chunk) and a stored full-text vector (2.2 KB) larger than the chunk's own text (1.2 KB), over 4.2M chunks |
| `clarity_search_documents` | 12 GB | page text and raw JSON-LD, 73% of documents being job listings |
| `clarity_job_postings` | 11 GB | the listing fields and their full-text vector |
| `clarity_image_cache` | 4.6 GB | the image bytes moved to Oxy Files (ADR 0043), never returned to the disk |

The image cache was rewritten (`VACUUM FULL`, 13 MB live) the same day:
4.6 GB → 22 MB.

## Chunks

A chunk stores its text, its embedding at **half precision** (`halfvec(1024)`)
and nothing derived from either.

- **Embeddings.** The semantic index and every query compare chunks at half
  precision (`searchChunkHalfvec`, migration 0034), so a float32 column kept
  twice the bytes for precision nothing read. Storing `halfvec` stores exactly
  the value `vector::halfvec(1024)` produced before: ranking is unchanged by
  construction.
- **Full-text vector.** The index is over the expression
  `to_tsvector('simple', text)` (`searchChunkTsvector`, migration 0040); a
  match uses the index and `ts_rank_cd` computes the vector for the matched
  chunks only — the same function on the same text, so lexical ranking is
  unchanged too.

### The compaction (one time)

Neither change can be made in place without a rewrite under an ACCESS
EXCLUSIVE lock, so the table is copied online into
`clarity_search_chunks_compact` and swapped:

1. **Deploy with migrations 0039–0042.** 0041 creates the copy and a trigger
   that mirrors every write on the live table into it.
2. **Run the one-shot** (an ECS task of the API image, like the other
   one-shots):

   ```bash
   bun packages/backend/dist/db/compact-search-chunks.js --target-database=clarity
   ```

   It copies the rows that predate the trigger (paced: it sleeps as long as it
   works), deletes copied rows the live table no longer has, compares both
   counts in one snapshot, builds the copy's GIN and HNSW indexes
   `CONCURRENTLY`, validates its foreign key and records the copy in
   `clarity_search_chunk_compaction`. It is idempotent: an interrupted run is
   run again.
3. **Deploy the swap** (0043–0045, `post`). It refuses unless the copy is
   recorded, its indexes valid and its foreign key validated; it then drops the
   live table and its trigger and gives the copy its name, constraints and
   index names. The one-shot and its table left the code with it; this section
   is the record of how the layout changed.

## Vectors

A chunk's vector lives beside it, in two narrow tables, not in the chunk row;
the chunks still owed one wait in a third:

| Table | Row | Read by |
|---|---|---|
| `clarity_search_chunk_embeddings` | the chunk's document, its vector's **binary code** (`binary_quantize`, one bit a dimension, 128 bytes) and model; written once the chunk is embedded, never before | the HNSW index over the codes |
| `clarity_search_chunk_backlog` | a chunk still owed a current embedding, and its document | the backlog sweep (`queueEmbeddingBacklog`, in id order through the primary key) |
| `clarity_search_chunk_vectors` | the half-precision vector, inline (`STORAGE PLAIN`) | the exact reordering of a search's candidates |

**Why.** Measured in production (2026-10-21), with the vector in the chunk row
and an HNSW index over the half-precision vectors (4.3 GB for 1.74M chunks):

- writing one vector read ~157 pages to place it in an index the cache could
  not hold, then rewrote the chunk row and every index on it. Those writes
  were the heaviest disk reader on the shared instance (Performance
  Insights, IO wait over 24 h: 0.45 of 2.39 average active sessions; over
  7 days 0.25 of 1.04);
- a search read the same index: 8,624 pages and 18.9 s for the jobs
  vertical's 1,000 nearest chunks, past the 10 s search timeout; 1,719 pages
  and 4.2 s for the web's 400;
- embedding the 2.6M chunks still owed a vector would have grown it to ~11 GB.

**How a search reads it.** The codes' HNSW index (~6× smaller than over the
halves) returns 8× the candidates the ranking needs, by Hamming distance; their
vectors are read with a bitmap scan, which the disk serves in parallel
(`effective_io_concurrency`: 6,000 random rows in 0.1 s instead of 2.7 s), and
ordered by their exact cosine distance.

**Ranking is not worse.** Measured on 346,800 production vectors (a 20% sample)
with 150 held-out short chunks as queries, against the exact nearest chunks:

| | chunk recall@400 | top-100 documents | chunk recall@1000 | top-200 documents |
|---|---|---|---|---|
| half-precision HNSW (before) | 0.962 | 0.988 | 0.970 | 0.994 |
| codes ×8, reordered exactly | 0.972 | 0.994 | 0.972 | — |
| codes ×6, reordered exactly | 0.959 | 0.993 | 0.961 | 0.994 |

### Insert-only codes

`clarity_search_chunk_embeddings` is only ever inserted into. A chunk stored
without its embedding goes into `clarity_search_chunk_backlog`
(`replaceDocumentChunks`); `storeChunkEmbeddings` inserts its embeddings row and
vector and deletes its backlog row in one statement. An embeddings row is
rewritten only when a different model embeds the chunk.

**Why.** Measured on production (2026-11-27, `pg_monitor`): the table had
15.1M rows (heap 4.0 GiB) under a 5.8 GiB HNSW index
(`clarity_search_chunk_embeddings_code_hnsw_idx`), 16.9M inserts, **14.56M
updates** (every embedding turned a NULL code into a real one), 1.40M deletes
(cascades from re-chunked documents), 1.42M dead tuples and 40 autovacuums.
Every autovacuum that finds a dead tuple runs pgvector's bulk delete: three
full passes over the HNSW index plus the graph repair, which also repairs every
element whose layer-0 neighbour list is not full ("Vacuuming can take a while
for HNSW indexes", pgvector's README). Those runs read ~5.2 TB in two weeks
(1.0–1.7 TB each, 3–40 h), and each lined up with an IO collapse of the shared
instance at its 6,000 IOPS limit. With no dead tuples PostgreSQL skips index
vacuuming, so an insert-only table removes the update-driven runs; the deletes
re-chunking cascades remain.

**Unembedded** means: no embeddings row by the current model
(`documentChunkState`, `queueChunkEmbeddings`, left-joined). The sweep reads
the backlog.

**The data move**, in two releases. A deploy whose post step fails rolls the
services back to the image it replaced (`.github/scripts/deploy-ecs-service.sh`)
without undoing the migrations that step already committed. The image before
this change writes NULL-code rows, so no release it can be rolled back to may
make them invalid:

| Release | Migration | Phase | What it does | Locks |
|---|---|---|---|---|
| 1 | 0062 | pre | creates the backlog (chunk → `clarity_search_chunks`, cascading) | SHARE ROW EXCLUSIVE on chunks, for an empty table |
| 1 | 0063 | pre | copies every `code is null` embeddings row (~300k) into it, through the partial index | KEY SHARE on each copied chunk |
| 1 | 0064 | post | copies the NULL-code rows the previous image wrote meanwhile, then deletes the NULL-code rows the backlog holds | KEY SHARE on each copied chunk, row locks |
| 2 | next | post | `code`/`model` NOT NULL without a scan under ACCESS EXCLUSIVE: a `CHECK (code IS NOT NULL AND model IS NOT NULL) NOT VALID`, validated in its own migration (SHARE UPDATE EXCLUSIVE, one read of the 4 GiB heap), then `SET NOT NULL` (proved from the check), and the old checks and `clarity_search_chunk_embeddings_unembedded_idx` dropped | ACCESS EXCLUSIVE twice, catalogue only |

Release 2 is deployed only once release 1 is serving: the image it can roll
back to then writes no NULL-code row. Release 1's one post migration is one
transaction: if it fails, nothing of it is committed, and the previous image
runs on against the NULL-code rows it reads (the backlog beside them is
unused until release 1 is deployed again).

0063 and 0064 lock each chunk (KEY SHARE, in id order) as they copy it: the
statement's snapshot can still show a NULL-code row whose chunk a concurrent
re-chunk has just deleted, and copying it would fail the backlog's foreign key
and abort the deploy. Locked, such a chunk drops out of the copy.

While the two images overlap, the previous one still writes NULL-code rows and
updates them. The new one treats such a row as unembedded and its
`storeChunkEmbeddings` fills it; a chunk the previous image embeds after 0063
leaves a backlog row behind, which the sweep drains by embedding the chunk once
more without rewriting it. A chunk the new image stores goes only into the
backlog: the previous image's worker finds nothing to update for it, and the
sweep embeds it.

**The operator checks.** Before release 1, the NULL-code count
(`select count(*) from clarity_search_chunk_embeddings where code is null`).
After its `pre`: the backlog's count is about the NULL-code count. After its
`post`: the NULL-code count is 0, the backlog's count is about the NULL-code
count before (less what was embedded meanwhile), and `n_tup_upd` of
`clarity_search_chunk_embeddings` in `pg_stat_user_tables` stops growing (a
model change is the one remaining cause). Before release 2, whether an
autovacuum of the table is running (`pg_stat_progress_vacuum`): its lock waits
cancel it (it runs again afterwards); an anti-wraparound vacuum is not
cancelled, and the migrations then fail after their retries; run the post step
again once it ends.

**One more HNSW vacuum, then none from updates.** Deleting the ~300k NULL-code
rows leaves ~300k dead tuples, so one autovacuum walks the HNSW index right
after release 1's post migration. One was due within hours anyway (1.42M
dead tuples against a 1.51M threshold). After it, updates no longer cause any.

### The split (one time)

The vector cannot leave the chunk row without a rewrite, so the table is copied
online, as for the compaction, into `clarity_search_chunks_compact` and the two
vector tables, and swapped:

1. **Deploy with migration 0050.** It creates the three tables and a trigger
   that mirrors every write on the live table into them.
2. **Run the one-shot** (an ECS task of the API image):

   ```bash
   bun packages/backend/dist/db/split-search-chunks.js --target-database=clarity
   ```

   It copies the rows that predate the trigger (paced), deletes copied rows
   whose chunk the live table no longer has, compares every count in one
   snapshot, builds the GIN and HNSW indexes `CONCURRENTLY`, adds and validates
   the three foreign keys (chunk → document, code → chunk, vector → code, each
   cascading) and records the copy in `clarity_search_chunk_split`. It is
   idempotent: an interrupted run is run again.
3. **Deploy the swap.** Its `post` migration refuses unless the copy is
   recorded, its indexes valid and its keys validated (0051–0053, `post`); it
   then drops the live table, its 4.3 GB index and its trigger, and gives the
   copy its name. The image it rolls out reads and writes vectors only in the
   two vector tables (`search/nearest-chunks.ts`, `storeChunkEmbeddings`). The
   one-shot and its table left the code with it; this section is the record
   of how the layout changed.

## Documents

A document stores what only it holds; what its chunks or its columns already
hold, it does not store again.

- **Page text.** Every indexed document is chunked from exactly the text it
  stores (`chunkText`: 2,000 characters every 1,600), so the text is its chunks
  laid end to end (`search/page-text.ts`). `main_content` keeps the text only
  when the chunks cannot give it back byte for byte: a document with no chunks
  (a `noindex` page), or a text `chunkText` cuts through a surrogate pair (the
  lone half is stored as U+FFFD). `getDocument`, `/v1/documents/:id` and
  `/v1/resolve` return the text from the chunks (`withPageText`); a result's
  snippet is cut from the first chunk, which holds the first 2,000 characters;
  a recrawl compares the new text with the chunks' (`documentChunkState`).
  Measured in production (2026-10-21): 2.8 KB a document over 1.3M documents.
- **JSON-LD.** Kept only for news, whose list falls back to it for a date or
  publisher its columns lack. Everything else a page states is a column,
  extracted when it is crawled. A job posting is projected once from its
  payload; a feed that lists it again without its page being read (still
  current, out of budget, or unreadable for now) records the sighting
  (`recordJobSighting`): exactly what re-ingesting the unchanged payload
  recorded — the document's observation, each listing's lifecycle status,
  reopening and `lastSeenAt`, the duplicate group's election — for every
  listing but those the last payload withdrew (`posting_absent`). It used to
  re-ingest a stored copy of the JSON-LD, 3.2 GB of it (2026-10-21).

`db/compact-document-text` (one-shot, idempotent, paced) cleared what rows
written before this stored twice, each row only if it still held what was read.

## Job postings

`clarity_job_postings.search_vector` (4.2 KB a listing) stays stored. Measured
alternatives, none of which keeps ranking and speed (2026-10-21):

- stripping positions (3.0 KB) breaks `ts_rank_cd`, which ranks by cover
  density and needs them;
- an expression index needs the exact text the vector is computed from, which
  `markdownToPlainText` builds in code; storing that text and computing the
  vector at query time made ranking a common query 40% slower (12.7 s → 17.6 s,
  every match is scored);
- `lz4` (already the default) does not compress a tsvector at all.

## Retention (draft, owner decision)

What grows without being read, and the one-shot that deletes it. **Nothing
here runs on its own**: `db/search-retention` is a dry run unless it is given
`--execute --confirm-delete=<database>`, and deleting production data is the
app owner's decision.

Measured on production (2026-11-27/28): the `clarity` database was 154.7 GiB
of a 440 GiB shared volume losing 6–11 GiB a day. A chunk costs ~5.8 KiB
across its three tables (vector 2.9 KiB, chunk 2.2 KiB, code 0.75 KiB); a job
document ~36 KiB with its ~3 chunks, its row (3.8 KiB) and its listing with
the listing's search vector, signatures, term bands and headline (15 KiB).

| Target | Deletes | Keeps |
|---|---|---|
| `crawl` | crawl pages and their fetch attempts of operations finished more than N days ago; the operations left without pages | operations still queued or running, `removal` operations, and the newest page of each job document's requested URL — job recrawls are queued under its operation's owner (`enqueueJobRecrawls`); only its attempts go |
| `job-vectors` | the half-precision vectors of dead job documents' chunks (btree-only table, cheap to vacuum) | codes, chunks, documents, listings |
| `job-documents` | dead job documents, as the worker's 90-day pass does, with their listings, chunks, codes, vectors, signatures, term bands, headlines, search vectors, reports and feed links; clusters re-elect | everything else |

A job document is **dead** when its retention clock (`coalesce(fetched_at,
updated_at)`) is older than N days and none of its listings is active, seen in
the last N days, or in a status other than closed, expired or removed —
`--include-stale` adds stale. Usage events are not a target: they are the
metering ledger and `consumeUsage`'s idempotency guard; the monthly rollups
hold the totals the quota and `/v1/usage` read.

**The semantic index.** Deleting a code leaves a deleted element in the HNSW
index over the codes, which VACUUM repairs element by element — reading the
graph from a disk that is already at its IOPS limit. So the vectors go first
(`job-vectors`: no HNSW change), and codes only in one purge
(`job-documents`) followed by `REINDEX INDEX CONCURRENTLY
clarity_search_chunk_embeddings_code_hnsw_idx` and then `VACUUM`, as the
pgvector README recommends after large deletes; the one-shot prints those
statements when it removed codes. A document whose vectors were dropped and
whose listing comes back keeps lexical ranking only until its text changes or
it is purged.

**Pacing.** Batches by key (documents by retention clock and id, through
`clarity_search_documents_job_retention_idx`; crawl pages by status and
`available_at`, through `clarity_crawl_pages_lease_idx`), each one short
transaction with `skip locked`, a 60 s statement and 5 s lock timeout; only
inside 01:00–07:00 UTC by default (`--window`); at half duty cycle; a batch
slower than `--max-batch-ms` pauses the run (`--pause-ms`) and halves the next
batch. The cursor it logs resumes it (`--after`); a run from the start is
correct too.

**Space.** `DELETE` frees space for reuse inside the tables: they stop growing
until it is used up. It does not return space to the volume (RDS storage never
shrinks; `VACUUM FULL` or `pg_repack` would return it to the free-space
metric).

```bash
# Dry run (counts and estimated bytes), then the real one, as ECS one-shots:
bun packages/backend/dist/db/search-retention.js --target-database=clarity --target=crawl
bun packages/backend/dist/db/search-retention.js --target-database=clarity --target=job-vectors \
  --days=30 --execute --confirm-delete=clarity
```
