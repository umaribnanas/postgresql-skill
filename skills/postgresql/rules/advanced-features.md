# Advanced Native PostgreSQL Features

## Contents

- `JSONB` modeling, operators & indexing
- Full-Text Search (`tsvector` + `GIN`)
- Fuzzy & trigram search (`pg_trgm`)
- Job queues with `FOR UPDATE SKIP LOCKED`
- `LISTEN` / `NOTIFY` & transactional outbox
- Range types & `EXCLUDE` constraints
- Advisory locks
- Triggers & high-value extensions

---

## `JSONB` modeling, operators & indexing

Use `jsonb` (binary parsed, indexable) — never `json` (plain text re-parsed on every access, except when exact key order/whitespace preservation is required).

- Keep core relational attributes (foreign keys, statuses, timestamps, numeric totals) as typed columns; use `jsonb` for sparse/extensible attributes.
- For containment queries (`payload @> '{"env":"prod"}'`), create a `jsonb_path_ops` GIN index (much smaller and faster than default `jsonb_ops`, though it only supports `@>` and `@?`/`@@` path operators, not `?`/`?|`/`?&` key-existence):

```sql
CREATE INDEX CONCURRENTLY idx_events_payload_gin
  ON events USING gin (payload jsonb_path_ops);

SELECT id FROM events WHERE payload @> '{"type": "checkout", "ok": true}';
```

- For targeting a single known JSONB field frequently, a B-tree expression index is much smaller than GIN:

```sql
CREATE INDEX CONCURRENTLY idx_events_region
  ON events ((payload->>'region'));
```

- PG 17+ supports SQL/JSON `JSON_TABLE()`, `JSON_EXISTS()`, `JSON_VALUE()`, and `JSON_QUERY()`.

---

## Full-Text Search (`tsvector` + `GIN`)

Combine a `GENERATED ALWAYS AS ... STORED` `tsvector` column with a `GIN` index and `websearch_to_tsquery` (safe against raw user syntax errors):

```sql
ALTER TABLE docs
  ADD COLUMN fts tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'B')
  ) STORED;

CREATE INDEX CONCURRENTLY idx_docs_fts ON docs USING gin (fts);

SELECT id, title, ts_rank_cd(fts, q) AS rank
FROM docs, websearch_to_tsquery('english', $1) AS q
WHERE fts @@ q
ORDER BY rank DESC
LIMIT 20;
```

---

## Fuzzy & substring search (`pg_trgm`)

For `ILIKE '%term%'` or typo-tolerant similarity search, enable `pg_trgm`:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY idx_products_name_trgm
  ON products USING gin (name gin_trgm_ops);

-- Supports fast %term% matching and similarity sorting:
SELECT id, name
FROM products
WHERE name ILIKE '%' || $1 || '%'
ORDER BY similarity(name, $1) DESC
LIMIT 20;
```

---

## Concurrent job queues (`SKIP LOCKED`)

PostgreSQL makes a durable, transactional work queue without external brokers for moderate throughput:

```sql
-- Partial index keeps queue scans instant even with millions of completed jobs:
CREATE INDEX CONCURRENTLY idx_jobs_ready
  ON jobs (run_at, id)
  WHERE status = 'queued';

-- Worker claim:
WITH picked AS (
  SELECT id
  FROM jobs
  WHERE status = 'queued' AND run_at <= now()
  ORDER BY run_at, id
  FOR UPDATE SKIP LOCKED
  LIMIT 10
)
UPDATE jobs j
SET status = 'processing', locked_at = now(), attempts = attempts + 1
FROM picked p
WHERE j.id = p.id
RETURNING j.*;
```

Always pair with a visibility/stale-lock reaper (e.g., reset jobs stuck in `'processing'` beyond a lease timeout) and an aggressive `autovacuum` setting on the `jobs` table.

---

## `LISTEN` / `NOTIFY`

`NOTIFY` fires **only after the surrounding transaction commits**, making it ideal as a low-latency wake-up signal for workers:

```sql
-- Producer (inside transaction):
INSERT INTO jobs (payload) VALUES ($1);
NOTIFY jobs_ready;
```

**Caveat**: `LISTEN`/`NOTIFY` payloads are limited to 8,000 bytes and are **not durable** if no listener is connected at commit time. Always persist the work/event in a table (transactional outbox / `jobs` table) and use `NOTIFY` purely as a nudge to wake consumers.

---

## Range types & `EXCLUDE` constraints

Prevent double-bookings, overlapping price windows, or conflicting schedules **at the database level** using `tstzrange` + `btree_gist` + `EXCLUDE USING gist`:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE room_bookings (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id    bigint NOT NULL,
  during     tstzrange NOT NULL,
  CHECK (NOT isempty(during)),
  EXCLUDE USING gist (room_id WITH =, during WITH &&)
);
```

PG 14+ also provides **multirange** types (`tstzmultirange`, `int4multirange`) for non-contiguous intervals.

---

## Advisory locks

Use application-defined locks (`pg_advisory_lock` / `pg_try_advisory_xact_lock`) for lightweight distributed coordination (e.g., leader election, single-flight cron jobs, migration locks):

```sql
-- Preferred: transaction-scoped non-blocking lock (auto-released on COMMIT/ROLLBACK)
SELECT pg_try_advisory_xact_lock(hashtext('daily-billing-rollup'));
```

Prefer `*_xact_lock` over session-level `pg_advisory_lock` so pooled connections never leak locks on crash or early return.

---

## Triggers & high-value extensions

- **Triggers**: Keep triggers short, deterministic, and side-effect-free. Use `BEFORE UPDATE` for `updated_at = now()` (skipping no-op updates with `WHEN (OLD.* IS DISTINCT FROM NEW.*)`).
- **Essential extensions**:
  - `pg_stat_statements` — query performance telemetry
  - `pg_trgm` — trigram similarity & fast `ILIKE '%...%'`
  - `btree_gist` — combining scalar `=` with range `&&` in `EXCLUDE` constraints
  - `citext` — case-insensitive text (or prefer `lower(col)` expression indexes / nondeterministic case-insensitive collations for better index predictability)
  - `pgcrypto` — cryptographic hashing / `gen_random_bytes` (note: `gen_random_uuid()` is built into core PG 13+)
  - `pgvector` — vector embeddings with `HNSW` / `IVFFlat` similarity indexes
