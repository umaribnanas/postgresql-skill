# Query Tuning & `EXPLAIN`

## Contents

- Reading `EXPLAIN (ANALYZE, BUFFERS)`
- Common plan red flags
- Sargability & planner traps
- Join strategies & `work_mem`
- Planner statistics & `CREATE STATISTICS`
- `pg_stat_statements` workflow

---

## Reading `EXPLAIN (ANALYZE, BUFFERS)`

Always include `ANALYZE` and `BUFFERS` (and `SETTINGS` on PG 12+ when non-default GUCs exist). For `INSERT`/`UPDATE`/`DELETE`, wrap in a rolled-back transaction so data isn't mutated:

```sql
BEGIN;
EXPLAIN (ANALYZE, BUFFERS, SETTINGS)
DELETE FROM sessions WHERE expires_at < now();
ROLLBACK;
```

Focus on four numbers at every node:
1. **`actual rows` vs `rows` (estimated)**: Off by >10x indicates stale `ANALYZE` stats, correlated columns, or non-sargable predicates.
2. **`actual time` & `loops`**: Total time for a node is `actual_time_end * loops`. A fast node (`0.05 ms`) with `loops=50000` is 2.5 seconds!
3. **`Buffers: shared hit=... read=...`**: `hit` = served from shared_buffers/OS; `read` = disk/OS page read. High total buffer touches per returned row signals scanning too much data.
4. **`Rows Removed by Filter`**: High numbers mean an index fetched rows only to discard them — add/extend the index or partial index.

---

## Common plan red flags

| Symptom in `EXPLAIN` | Likely Cause | Fix |
| --- | --- | --- |
| `Seq Scan` on a large table returning few rows | Missing index, non-sargable filter, type mismatch, or stale stats | Add targeted index, fix predicate/types, run `ANALYZE` |
| `Sort Method: external merge Disk` | `work_mem` too small for sort | Add index matching `ORDER BY`, filter earlier, or raise `work_mem` for session |
| `Hash ... Batches: >1` | Hash table spilled to temp files | Filter earlier, or tune `work_mem` / `hash_mem_multiplier` |
| `Nested Loop` with huge outer rows & inner `Seq Scan` | Missing join key index or severely underestimated outer rows | Index inner join column; run `ANALYZE` / add extended stats |
| `Heap Fetches: <large>` on Index-Only Scan | Table visibility map out of date | Tune autovacuum / run `VACUUM table_name` |
| `SubPlan` executed per row | Correlated subquery not decorrelated | Rewrite as `JOIN`, `LATERAL`, or `EXISTS` |

---

## Sargability & planner traps

Keep indexed columns bare on one side of the operator:

**Incorrect (prevents B-tree index usage):**

```sql
WHERE date_trunc('day', created_at) = '2026-12-01'
WHERE lower(email) = 'alice@example.com'      -- unless expression index exists
WHERE total_cents * 1.1 > 10000
WHERE id::text = $1                           -- type mismatch!
```

**Correct:**

```sql
WHERE created_at >= '2026-12-01 00:00:00+00'
  AND created_at <  '2026-12-02 00:00:00+00'
WHERE total_cents > 10000 / 1.1
WHERE id = $1::bigint
```

Also watch out for `OR` across different columns (`WHERE a = $1 OR b = $2`), which often forces `BitmapOr` or `Seq Scan`. When appropriate, `UNION ALL` (with mutually exclusive branches) or separate indexed queries can be far faster.

---

## Join strategies & `work_mem`

PostgreSQL chooses among three join algorithms:
- **Nested Loop**: Best when outer side is small and inner side has an index on the join key.
- **Hash Join**: Best for medium/large equi-joins without pre-sorted input; builds hash table in `work_mem`.
- **Merge Join**: Best for very large datasets already sorted on the join key (via index or sort).

Set `work_mem` conservatively globally (since each sort/hash node per parallel worker can allocate up to `work_mem`), and raise it locally for specific analytical sessions (`SET LOCAL work_mem = '128MB';`).

---

## Planner statistics & `CREATE STATISTICS`

PostgreSQL assumes column values are independent by default. If two columns are strongly correlated (e.g., `country` and `city`, or `tenant_id` and `plan_tier`), row estimates can be wildly off, causing bad join choices. Create **extended statistics**:

```sql
CREATE STATISTICS st_locations_country_city (dependencies, ndistinct, mcv)
  ON country, city FROM locations;
ANALYZE locations;
```

Also raise `ALTER TABLE ... ALTER COLUMN ... SET STATISTICS 500;` (default `100`) on highly skewed columns.

---

## `pg_stat_statements` workflow

Enable `pg_stat_statements` in `shared_preload_libraries` (`CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`) and rank the heaviest queries:

```sql
SELECT
  queryid,
  calls,
  round(total_exec_time::numeric, 1) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  rows,
  shared_blks_hit,
  shared_blks_read,
  left(query, 120) AS query_snippet
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
```

Optimize high-`total_exec_time` queries first (not just slowest single-run queries) — a 15 ms query called 10,000 times/minute dominates CPU and I/O.
