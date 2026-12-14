# CRUD & SQL Patterns

## Contents

- Parameterization & dynamic SQL safety
- `RETURNING` & avoiding extra round trips
- Atomic upserts (`ON CONFLICT` & `MERGE`)
- Safe `NULL` handling (`IS DISTINCT FROM`, `NOT EXISTS`)
- Keyset (cursor) pagination vs `OFFSET`
- CTEs (`MATERIALIZED` vs inlined) & writable CTEs
- Window functions & `LATERAL` joins
- Bulk inserts (`COPY` & `unnest`)

---

## Parameterization & dynamic SQL safety

Never concatenate user input into SQL. Always use bind parameters (`$1, $2`). Inside PL/pgSQL dynamic SQL (`EXECUTE`), separate identifiers from values:

**Incorrect:**

```sql
EXECUTE 'SELECT * FROM ' || table_name || ' WHERE email = ''' || user_email || '''';
```

**Correct:**

```sql
EXECUTE format('SELECT id, email FROM %I.%I WHERE email = $1', schema_name, table_name)
USING user_email;
```

---

## `RETURNING` & `OLD` / `NEW`

Return modified rows in a single statement instead of issuing a follow-up `SELECT`:

```sql
UPDATE accounts
SET balance_cents = balance_cents - $2,
    updated_at = now()
WHERE id = $1
  AND balance_cents >= $2
RETURNING id, balance_cents, updated_at;
```

*(Note: PostgreSQL 18 adds `OLD` and `NEW` alias support inside `RETURNING` for `INSERT`/`UPDATE`/`DELETE`/`MERGE`.)*

---

## Atomic upserts (`ON CONFLICT` & `MERGE`)

Never implement upsert as `SELECT` followed by `INSERT` or `UPDATE` — concurrent requests will hit race conditions (`23505 unique_violation`).

**`INSERT ... ON CONFLICT` (single-table upsert):**

```sql
INSERT INTO feature_flags (key, enabled, updated_at)
VALUES ($1, $2, now())
ON CONFLICT (key) DO UPDATE
  SET enabled    = EXCLUDED.enabled,
      updated_at = now()
  -- Skip heap write + WAL + index churn when nothing actually changed:
  WHERE feature_flags.enabled IS DISTINCT FROM EXCLUDED.enabled
RETURNING key, enabled, updated_at;
```

To skip duplicates silently without overwriting: `ON CONFLICT (key) DO NOTHING`.

**`MERGE` (PG 15+, returning support in PG 17+):** Use when syncing a staging/source dataset with `WHEN MATCHED` / `WHEN NOT MATCHED` / `WHEN NOT MATCHED BY SOURCE` (PG 17+) rules:

```sql
MERGE INTO inventory AS t
USING incoming_stock AS s
ON t.sku = s.sku
WHEN MATCHED AND s.qty = 0 THEN
  DELETE
WHEN MATCHED THEN
  UPDATE SET qty = s.qty, updated_at = now()
WHEN NOT MATCHED THEN
  INSERT (sku, qty) VALUES (s.sku, s.qty);
```

---

## Safe `NULL` handling

- Use `IS DISTINCT FROM` / `IS NOT DISTINCT FROM` when comparing nullable columns instead of `=` / `<>`.
- Never use `NOT IN (SELECT ...)` if the subquery can return `NULL` — `x NOT IN (1, NULL)` evaluates to `UNKNOWN`, returning **zero rows**. Always use `NOT EXISTS`:

**Incorrect:**

```sql
SELECT id FROM users WHERE id NOT IN (SELECT user_id FROM banned_users);
```

**Correct:**

```sql
SELECT u.id
FROM users u
WHERE NOT EXISTS (
  SELECT 1 FROM banned_users b WHERE b.user_id = u.id
);
```

---

## Keyset (cursor) pagination

`OFFSET N` forces PostgreSQL to scan and discard `N` rows on every page and drifts when rows are inserted/deleted. Use tuple comparison on an indexed unique sort key:

**Incorrect:**

```sql
SELECT id, title, created_at
FROM posts
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 10000;
```

**Correct:**

```sql
-- Requires index: CREATE INDEX idx_posts_created_id ON posts (created_at DESC, id DESC);
SELECT id, title, created_at
FROM posts
WHERE (created_at, id) < ($1::timestamptz, $2::bigint)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

---

## CTEs (`WITH`) & writable CTEs

Since PostgreSQL 12, non-recursive CTEs referenced once without side effects are **inlined** by the planner (like subqueries) unless annotated `AS MATERIALIZED` or `AS NOT MATERIALIZED`.

- Force evaluation once (e.g., expensive function or optimization fence): `WITH expensive AS MATERIALIZED (...)`.
- Force inlining (e.g., push outer `WHERE` predicates down): `WITH filtered AS NOT MATERIALIZED (...)`.
- **Writable CTEs** execute `INSERT`/`UPDATE`/`DELETE` atomically in one snapshot (note: they share the same snapshot, so a later CTE cannot see rows modified by an earlier CTE except via `RETURNING`).

---

## Window functions & `LATERAL` joins

Use window functions instead of self-joins for rankings, running totals, and deduplication:

```sql
-- Latest order per customer via DISTINCT ON (Postgres specialty)
SELECT DISTINCT ON (customer_id)
  customer_id, id AS order_id, created_at, total_cents
FROM orders
ORDER BY customer_id, created_at DESC, id DESC;
```

Use `CROSS JOIN LATERAL` / `LEFT JOIN LATERAL` for "top-N per group" with index support:

```sql
SELECT c.id, c.name, recent.*
FROM customers c
LEFT JOIN LATERAL (
  SELECT o.id, o.total_cents, o.created_at
  FROM orders o
  WHERE o.customer_id = c.id
  ORDER BY o.created_at DESC
  LIMIT 3
) recent ON true;
```

---

## Bulk inserts & updates

Instead of looping single-row inserts, batch with multi-row `VALUES`, `unnest` arrays, or `COPY`:

```sql
-- Parameterized batch insert/upsert via unnest (2 bind params total, no query-size limit bloat)
INSERT INTO metrics (host_id, recorded_at, cpu_pct)
SELECT *
FROM unnest($1::bigint[], $2::timestamptz[], $3::numeric[]) AS t(host_id, recorded_at, cpu_pct)
ON CONFLICT (host_id, recorded_at) DO NOTHING;
```

For bulk updates from arrays or staging values, `UPDATE target t SET col = s.col FROM unnest(...) AS s(...) WHERE t.id = s.id`. For massive loads (>100k rows), use `COPY ... FROM STDIN`.
