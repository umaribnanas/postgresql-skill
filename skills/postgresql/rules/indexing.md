# Indexing Strategies

## Contents

- Index types & when to use each
- Composite B-tree column ordering
- Partial, expression & covering (`INCLUDE`) indexes
- `CONCURRENTLY` & `INVALID` indexes
- HOT updates & fillfactor
- Detecting unused & duplicate indexes

---

## Index types

| Index Type | Best For | Operators / Notes |
| --- | --- | --- |
| **B-tree** (default) | Equality, ranges, sorting, `IS NULL`, prefix `LIKE 'abc%'` (with `C` collation or `text_pattern_ops`) | `<, <=, =, >=, >`, `BETWEEN`, `IN`, `ORDER BY` |
| **GIN** | `jsonb`, arrays (`text[]`, `bigint[]`), `tsvector`, `pg_trgm` | `@>`, `?`, `?&`, `?|`, `&&`, `@@`, `%`, `ILIKE` |
| **GiST** | Ranges (`tstzrange`), PostGIS geometry, `EXCLUDE` constraints, KNN `<->` | `&&`, `@>`, `<@`, `-|-`, `<->` |
| **SP-GiST** | Non-balanced partitioned spaces (IP/inet prefixes, quadtrees, phone prefixes) | `<<`, `>>`, `^@` |
| **BRIN** | Huge append-only / physically ordered tables (time-series logs, events) | Stores min/max per block range; 100x–1000x smaller than B-tree |
| **Hash** | Pure equality (`=`) on large keys where smaller index size matters (crash-safe since PG 10) | `=` only (no range, no `ORDER BY`, no `UNIQUE`) |

---

## Composite B-tree column ordering

Follow **Equality → Sort → Range** (or equality columns most selective first, depending on query mix):

```sql
-- Query: WHERE tenant_id = $1 AND status = 'open' AND created_at >= $2 ORDER BY created_at DESC
CREATE INDEX CONCURRENTLY idx_tickets_tenant_status_created
  ON tickets (tenant_id, status, created_at DESC);
```

- A composite index on `(a, b, c)` supports `(a)`, `(a, b)`, and `(a, b, c)` (plus skip scans in PG 18+ when `a` has low cardinality, though explicit leading columns remain best).
- It does **not** efficiently serve `WHERE b = $1` alone on PG ≤ 17.
- Match sort direction when ordering across mixed directions (`ORDER BY a ASC, b DESC` needs `(a ASC, b DESC)` or `(a DESC, b ASC)` — Postgres can scan a single B-tree backwards, but only if all relative directions match or invert uniformly).

---

## Partial, expression & covering indexes

### Partial indexes

Index only the subset of rows queries actually target:

```sql
-- Tiny, fast index only for active/unprocessed rows
CREATE INDEX CONCURRENTLY idx_jobs_pending
  ON jobs (run_at, id)
  WHERE status = 'queued';
```

Note: Queries **must** include the exact `WHERE status = 'queued'` predicate (or an implication the planner can prove) to use the partial index.

### Expression indexes

Index the exact expression used in `WHERE` / `ORDER BY`:

```sql
CREATE UNIQUE INDEX CONCURRENTLY uq_users_lower_email
  ON users (lower(email));
```

### Covering indexes (`INCLUDE`)

Store non-key payload columns at the leaf level to enable **Index-Only Scans** (without bloating internal B-tree nodes or forcing uniqueness on the included columns):

```sql
CREATE UNIQUE INDEX CONCURRENTLY uq_orders_number_cover
  ON orders (order_number)
  INCLUDE (status, total_cents);
```

Remember: Index-Only Scans still consult the **Visibility Map**. If a table isn't vacuumed frequently enough, Postgres must still fetch heap pages (`Heap Fetches > 0` in `EXPLAIN`).

---

## `CONCURRENTLY` & failed builds

Always use `CONCURRENTLY` when creating or dropping indexes on active production tables:

```sql
CREATE INDEX CONCURRENTLY idx_events_user_id ON events (user_id);
DROP INDEX CONCURRENTLY IF EXISTS idx_events_old;
```

- `CREATE INDEX CONCURRENTLY` cannot run inside a `BEGIN ... COMMIT` transaction block.
- If `CONCURRENTLY` fails (e.g. unique violation or deadlock), it leaves behind an **`INVALID`** index that still slows writes and cannot be used by queries. Check and clean up:

```sql
SELECT indexrelid::regclass, indisvalid
FROM pg_index
WHERE NOT indisvalid;

-- Fix: DROP INDEX CONCURRENTLY <name>; then recreate.
```

---

## HOT updates & `fillfactor`

When an `UPDATE` modifies **only non-indexed columns** and there is free space on the same 8KB heap page, PostgreSQL performs a **HOT (Heap-Only Tuple)** update — skipping all index updates!

- Avoid indexing frequently updated columns (e.g., `last_seen_at`, `login_count`) unless queries actually filter/sort by them.
- On update-heavy tables, set `fillfactor = 80` or `90` (`ALTER TABLE t SET (fillfactor = 85);`) so pages keep headroom for HOT updates.

---

## Finding unused or duplicate indexes

Before adding an index, check existing indexes (`\d+ table_name`) and look for redundant prefix indexes (e.g., an index on `(a)` is usually redundant if `(a, b)` already exists, unless `(a)` is `UNIQUE` or vastly smaller). See [diagnostics.md](./diagnostics.md) and [scripts/inspect-db.sql](../scripts/inspect-db.sql) for unused-index queries.
