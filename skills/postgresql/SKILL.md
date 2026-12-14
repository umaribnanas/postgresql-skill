---
name: postgresql
description: >-
  Comprehensive, ORM-agnostic PostgreSQL guidance covering schema design, data types,
  CRUD SQL patterns, indexing strategies, EXPLAIN query tuning, zero-downtime migrations,
  runtime diagnostics, security/RLS, and native Postgres features (JSONB, FTS, SKIP LOCKED,
  range types, partitioning, extensions). Use whenever designing Postgres tables, writing or
  optimizing SQL queries, creating indexes, authoring migrations, debugging locks/vacuum/bloat,
  or configuring roles and Row-Level Security.
---

# PostgreSQL

Production PostgreSQL engineering reference for SQL, schema architecture, query performance, safe operations, and native database capabilities — without ORM abstractions.

## Principles

1. **Let the database enforce invariants.** Use `NOT NULL`, `CHECK`, `UNIQUE`, `FOREIGN KEY`, and `EXCLUDE` constraints rather than relying solely on application code.
2. **Design for concurrency and zero downtime.** Every DDL change on live tables must account for `ACCESS EXCLUSIVE` locks, lock queues, and long-running transactions.
3. **Measure before optimizing.** Always inspect `EXPLAIN (ANALYZE, BUFFERS)` and `pg_stat_statements` rather than guessing query plans or blindly adding indexes.
4. **Use PostgreSQL's native primitives.** Leverage `ON CONFLICT`, `MERGE`, `RETURNING`, `FOR UPDATE SKIP LOCKED`, `GENERATED ALWAYS AS`, `JSONB`, `tsvector`, and range types before introducing external queues or caches.
5. **Default to strict types and least privilege.** Prefer `bigint GENERATED ALWAYS AS IDENTITY`, `timestamptz`, `numeric`, and `text`; isolate application roles from schema ownership.

## Critical Rules

### Schema & Types → [rules/schema-and-types.md](./rules/schema-and-types.md)

- **Use `bigint GENERATED ALWAYS AS IDENTITY`** for surrogate primary keys — never `serial`/`bigserial` on new tables. For UUIDs, use native 16-byte `uuid` with `uuidv7()` (PG 18+) or `gen_random_uuid()` (PG 13+); see [rules/extensions.md](./rules/extensions.md).
- **Always use `timestamptz` (`timestamp with time zone`)**, never `timestamp` (without time zone).
- **Never use `float`/`real`/`double precision` for money or exact decimals.** Use `numeric(p, s)` or integer minor units (`bigint`).
- **Use `text` over `varchar(n)`.** Add a `CHECK (char_length(col) <= n)` constraint when a max length is actually required; `text` and `varchar(n)` share identical storage and performance, and `CHECK` constraints can be changed without table rewrites.
- **Explicitly index foreign keys** when child tables are queried, joined, or deleted from via parent rows — PostgreSQL does not auto-index FK columns.
- **Keep identifiers lowercase `snake_case` and unquoted** to avoid case-sensitivity bugs.

### CRUD & SQL → [rules/crud-and-sql.md](./rules/crud-and-sql.md)

- **Always parameterize user input (`$1, $2`).** Never interpolate values into SQL strings. For dynamic identifiers, use `format('%I', ...)` or `quote_ident()`.
- **Use `RETURNING` to avoid extra round trips** after `INSERT`, `UPDATE`, `DELETE`, or `MERGE`.
- **Use `INSERT ... ON CONFLICT` or `MERGE` for upserts** instead of `SELECT`-then-`INSERT` (which races under concurrency).
- **Use keyset (cursor) pagination** (`WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT $3`) for large datasets — never `OFFSET` on deep pages.
- **Avoid `SELECT *` in application queries.** Select explicit columns so covering indexes (`INCLUDE`), schema evolution, and network bandwidth work in your favor.
- **Prefer `EXISTS` / `NOT EXISTS` over `IN` / `NOT IN`** on subqueries — `NOT IN` returns zero rows if the subquery yields any `NULL`.

### Indexing → [rules/indexing.md](./rules/indexing.md)

- **Create/drop indexes with `CONCURRENTLY`** in production (`CREATE INDEX CONCURRENTLY`) to avoid blocking writes. Never run `CONCURRENTLY` inside a transaction block.
- **Order composite B-tree columns as Equality → Sort/Range (ESR)**, or highest selectivity equality first, and remember leftmost-prefix usage.
- **Use partial indexes (`WHERE ...`)** for skewed predicates (e.g., `WHERE deleted_at IS NULL` or `WHERE status = 'pending'`) to keep indexes tiny and hot in RAM.
- **Use `GIN` for `jsonb`, arrays, and `tsvector`; `GiST` for ranges/geometry/exclusion constraints; `BRIN` for huge append-only time-series tables.**
- **Drop unused and redundant indexes.** Every extra index slows down `INSERT`/`UPDATE`/`DELETE` and prevents HOT (Heap-Only Tuple) updates.

### Query Tuning → [rules/query-tuning.md](./rules/query-tuning.md)

- **Always run `EXPLAIN (ANALYZE, BUFFERS)`** (in a rolled-back transaction for writes) to inspect actual vs. estimated rows, buffer hits/reads, and sort/hash spills.
- **Keep predicates sargable.** Never wrap an indexed column in a function or expression (`WHERE lower(email) = $1` needs an expression index on `lower(email)` or `citext`).
- **Avoid correlated subqueries in `SELECT` lists** on large result sets; rewrite as `JOIN`, `LATERAL`, or window functions.
- **Watch for `work_mem` spills** (`Sort Method: external merge Disk` or `Batches: >1` in Hash Join) and `Rows Removed by Filter` (sign of a missing or unselective index).

### Zero-Downtime Migrations → [rules/migrations.md](./rules/migrations.md)

- **Always set `lock_timeout` and `statement_timeout`** before running DDL in production so a blocked migration fails fast instead of queuing behind a long query and stalling all traffic.
- **Never add a column with a volatile `DEFAULT`** or rewrite a large table synchronously. (Non-volatile defaults since PG 11 are metadata-only, except when combined with operations that force a rewrite like changing column types.)
- **Add `CHECK` and `FOREIGN KEY` constraints in two steps:** `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT ...` in a separate transaction (which only takes `SHARE UPDATE EXCLUSIVE`, not `ACCESS EXCLUSIVE`).
- **Use expand-and-contract** for renames, splits, or type changes on live tables; backfill in small keyset batches with `COMMIT` between batches.

### Diagnostics & Maintenance → [rules/diagnostics.md](./rules/diagnostics.md)

- **Monitor `pg_stat_activity` + `pg_blocking_pids(pid)`** to identify lock chains and `idle in transaction` sessions (which hold back `xmin` and block `VACUUM`).
- **Tune autovacuum per hot table** (especially high-churn queues/updates) rather than letting default scale factors (20% dead tuples) cause bloat or transaction ID wraparound risk.
- **Use `pg_stat_statements`** to rank queries by `total_exec_time`, `mean_exec_time`, and `shared_blks_read`.

### Security & RLS → [rules/security.md](./rules/security.md)

- **Never run applications as a superuser or table owner.** Separate a migration/owner role from a least-privilege runtime role (`SELECT, INSERT, UPDATE, DELETE` only).
- **Always set `SET search_path = ''` (or `pg_catalog, pg_temp` carefully) on `SECURITY DEFINER` functions** and schema-qualify all object references inside them.
- **Index columns used in Row-Level Security (`RLS`) policies** and wrap `current_setting(...)` / helper calls in `(SELECT ...)` initPlans when stable per statement so RLS doesn't force per-row re-evaluation.
- **Enforce `scram-sha-256` authentication and TLS (`sslmode=verify-full`)**; never expose Postgres directly to the public internet without allowlisting/tunnels.

## Key Patterns

```sql
-- 1. Production table template
CREATE TABLE orders (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   bigint NOT NULL,
  user_id     bigint NOT NULL REFERENCES users (id),
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  total_cents bigint NOT NULL CHECK (total_cents >= 0),
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Explicit FK + partial + composite ESR index
CREATE INDEX CONCURRENTLY idx_orders_tenant_status_created
  ON orders (tenant_id, created_at DESC)
  WHERE status = 'pending';

-- 2. Atomic upsert with RETURNING
INSERT INTO user_settings (user_id, theme, updated_at)
VALUES ($1, $2, now())
ON CONFLICT (user_id) DO UPDATE
  SET theme = EXCLUDED.theme,
      updated_at = now()
  WHERE user_settings.theme IS DISTINCT FROM EXCLUDED.theme
RETURNING user_id, theme, updated_at;

-- 3. Concurrent job queue claim with SKIP LOCKED
WITH next_job AS (
  SELECT id
  FROM jobs
  WHERE status = 'queued' AND run_at <= now()
  ORDER BY run_at, id
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
UPDATE jobs
SET status = 'running', started_at = now(), attempts = attempts + 1
FROM next_job
WHERE jobs.id = next_job.id
RETURNING jobs.*;
```

## Feature Selection Matrix

| Need | PostgreSQL Native Feature | Guide |
| --- | --- | --- |
| Primary keys | `bigint GENERATED ALWAYS AS IDENTITY` or UUIDv7 | [schema-and-types.md](./rules/schema-and-types.md) |
| Semi-structured attributes | `jsonb` + `GIN` (`jsonb_path_ops`) | [advanced-features.md](./rules/advanced-features.md) |
| Full-text search | Generated `tsvector` + `GIN` + `websearch_to_tsquery` | [advanced-features.md](./rules/advanced-features.md) |
| Fuzzy / substring search | `pg_trgm` + `GIN` (`gin_trgm_ops`) | [advanced-features.md](./rules/advanced-features.md) |
| Non-overlapping schedules/prices | `tstzrange` / `numrange` + `EXCLUDE USING gist` | [advanced-features.md](./rules/advanced-features.md) |
| Background job queue | `FOR UPDATE SKIP LOCKED` + partial index | [advanced-features.md](./rules/advanced-features.md) |
| Real-time events | `LISTEN` / `NOTIFY` (with transactional outbox) | [advanced-features.md](./rules/advanced-features.md) |
| Multi-tenant isolation | Row-Level Security (`CREATE POLICY`) | [security.md](./rules/security.md) |
| Large time-series tables | Declarative `RANGE` partitioning + `BRIN` | [schema-and-types.md](./rules/schema-and-types.md) |
| Vector similarity search | `pgvector` (`HNSW` / `IVFFlat`) | [extensions.md](./rules/extensions.md) |
| UUIDs & extensions | `gen_random_uuid()`, `uuidv7()`, `pg_trgm`, `postgis`, `ltree` | [extensions.md](./rules/extensions.md) |

## Diagnostic & Review Workflow

1. **Inspect environment & version**: Check `SELECT version();` and `SHOW server_version_num;` — capabilities like `MERGE` (PG 15+), `GENERATED` stored/virtual (PG 12+/18+), `NULLS NOT DISTINCT` (PG 15+), `JSON_TABLE` (PG 17+), and native `uuidv7()` (PG 18+) depend on version.
2. **Check live state (when connected)**: Run [scripts/inspect-db.sql](./scripts/inspect-db.sql) with `psql -f` for read-only visibility into active queries, lock contention, table/index bloat, unused indexes, and cache hit ratios.
3. **Profile queries**: Capture `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)` for target queries before proposing index or SQL rewrites.
4. **Validate migrations safely**: Verify every DDL statement uses `lock_timeout`, avoids table rewrites, uses `CONCURRENTLY` for indexes, and validates constraints out-of-band (`NOT VALID` → `VALIDATE CONSTRAINT`).

## Detailed References

- [rules/schema-and-types.md](./rules/schema-and-types.md) — Data types, identity/UUIDs, constraints, generated columns, domains, partitioning
- [rules/crud-and-sql.md](./rules/crud-and-sql.md) — Parameterized SQL, `ON CONFLICT`, `MERGE`, `RETURNING`, CTEs, window functions, `LATERAL`, keyset pagination
- [rules/indexing.md](./rules/indexing.md) — B-tree, composite ordering, partial/expression/covering indexes, GIN, GiST, BRIN, `CONCURRENTLY`
- [rules/query-tuning.md](./rules/query-tuning.md) — `EXPLAIN (ANALYZE, BUFFERS)`, sargability, join algorithms, `pg_stat_statements`, batching
- [rules/migrations.md](./rules/migrations.md) — Expand-and-contract, `lock_timeout`, `NOT VALID`, safe backfills, lock matrix
- [rules/diagnostics.md](./rules/diagnostics.md) — `pg_stat_activity`, locks, autovacuum, bloat, wraparound, cache hit ratio, WAL
- [rules/security.md](./rules/security.md) — Roles, privileges, RLS patterns, `SECURITY DEFINER`, `search_path`, TLS & auth
- [rules/advanced-features.md](./rules/advanced-features.md) — `JSONB`, FTS, `SKIP LOCKED`, `LISTEN`/`NOTIFY`, advisory locks, range/exclusion constraints, triggers
- [rules/extensions.md](./rules/extensions.md) — UUIDs (`uuidv7()`, `gen_random_uuid()`, `uuid-ossp`, `pg_uuidv7`) and core/ecosystem extensions (`pg_trgm`, `postgis`, `pgvector`, `ltree`, `pg_repack`, `hypopg`)
- [scripts/inspect-db.sql](./scripts/inspect-db.sql) — Read-only `psql` diagnostic query suite
