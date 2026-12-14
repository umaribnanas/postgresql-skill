# PostgreSQL Always-On Rules

When working with PostgreSQL schemas, queries, migrations, security, or diagnostics:

- **Consult the `postgresql` skill** (`skills/postgresql/SKILL.md` and its `rules/*.md` guides) for full patterns, examples, and edge cases.
- **Schema & Types**:
  - Use `bigint GENERATED ALWAYS AS IDENTITY` for surrogate primary keys (never `serial`/`bigserial`).
  - Use `uuid` (16-byte) for UUIDs — `uuidv7()` on PG 18+, `gen_random_uuid()` on PG 13+ (no `uuid-ossp` needed for v4).
  - Always use `timestamptz` (never `timestamp` without time zone).
  - Use `numeric(p, s)` or `bigint` minor units for money/exact decimals — never `float`/`real`/`double precision`.
  - Prefer `text` (+ `CHECK` if bounded) over `varchar(n)`.
  - Explicitly index foreign keys when child tables are filtered, joined, or deleted via parents.
- **CRUD & SQL**:
  - Always parameterize values (`$1, $2`); never interpolate untrusted input. Use `format('%I', ...)` for dynamic identifiers.
  - Use `INSERT ... ON CONFLICT` or `MERGE` with `RETURNING` instead of `SELECT`-then-`INSERT`.
  - Use keyset pagination instead of deep `OFFSET`, and `NOT EXISTS` instead of `NOT IN` on nullable subqueries.
- **Indexing & Query Tuning**:
  - Create/drop production indexes with `CONCURRENTLY` (outside transaction blocks).
  - Run `EXPLAIN (ANALYZE, BUFFERS)` before guessing query optimizations; keep predicates sargable.
- **Zero-Downtime Migrations**:
  - Always set `lock_timeout` (e.g., `'2s'`) before DDL on live tables.
  - Add `CHECK` and `FOREIGN KEY` constraints as `NOT VALID`, then `VALIDATE CONSTRAINT` in a separate transaction.
  - Use expand-and-contract and small keyset batches for live table backfills or column type changes.
- **Security & Extensions**:
  - Separate migration/owner roles from least-privilege application runtime roles.
  - Pin `SET search_path = ''` and schema-qualify all references in `SECURITY DEFINER` functions.
  - Wrap `current_setting(...)` in `(SELECT ...)` inside RLS policies so Postgres caches an `InitPlan`.
