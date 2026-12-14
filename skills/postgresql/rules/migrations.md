# Zero-Downtime Migrations & Locking

## Contents

- Why migrations cause outages (lock queueing)
- Mandatory timeouts (`lock_timeout`, `statement_timeout`)
- Safe vs dangerous DDL operations
- Adding `CHECK` & `FOREIGN KEY` constraints (`NOT VALID`)
- Expand-and-contract pattern
- Safe batched backfills

---

## Lock queueing — the #1 migration outage

Even a millisecond `ALTER TABLE` acquires an **`ACCESS EXCLUSIVE`** lock. If a slow `SELECT` or `idle in transaction` session holds `ACCESS SHARE` on that table, the `ALTER TABLE` waits in the lock queue — and **every new `SELECT`, `INSERT`, `UPDATE`, `DELETE` queues behind the waiting `ALTER TABLE`**, taking down the application.

Always set `lock_timeout` and `statement_timeout` inside migration sessions:

```sql
SET lock_timeout = '2s';
SET statement_timeout = '30s';

-- If it cannot acquire the lock within 2s, it fails safely instead of piling up traffic.
ALTER TABLE orders ADD COLUMN discount_code text;
```

---

## Safe vs dangerous DDL

| Operation | Lock & Rewrite Behavior | Safe Pattern |
| --- | --- | --- |
| `ADD COLUMN col type` (nullable, no default) | Metadata-only (`ACCESS EXCLUSIVE` briefly) | Set `lock_timeout` |
| `ADD COLUMN col type NOT NULL DEFAULT 'x'` | Metadata-only since **PG 11+** for non-volatile defaults! Volatile defaults (e.g. `random()`) still rewrite | Check expression volatility; set `lock_timeout` |
| `ADD COLUMN ... CHECK (...)` or `ADD CONSTRAINT ... CHECK` | Scans entire table while holding `ACCESS EXCLUSIVE` | Use `NOT VALID` + `VALIDATE CONSTRAINT` |
| `ADD FOREIGN KEY` | Takes `SHARE ROW EXCLUSIVE` on both parent & child tables and scans child | Use `NOT VALID` + `VALIDATE CONSTRAINT` |
| `CREATE INDEX` | Blocks writes (`SHARE` lock) | Always `CREATE INDEX CONCURRENTLY` (outside tx) |
| `SET NOT NULL` on existing column | Scans whole table under `ACCESS EXCLUSIVE` unless a valid `CHECK (col IS NOT NULL)` already exists (PG 12+) | Add `CHECK (col IS NOT NULL) NOT VALID`, `VALIDATE`, then `SET NOT NULL` |
| `ALTER COLUMN ... TYPE` | Usually rewrites entire table under `ACCESS EXCLUSIVE` (exceptions: `varchar(10)` → `varchar(50)` or `text`) | Use expand-and-contract |
| `RENAME COLUMN` / `RENAME TABLE` | Instant metadata change, **breaks running app code** expecting old name | Use expand-and-contract |

---

## Two-step constraints (`NOT VALID` → `VALIDATE`)

```sql
-- Step 1: Metadata-only; brief lock with lock_timeout
SET lock_timeout = '2s';
ALTER TABLE orders
  ADD CONSTRAINT chk_orders_total_nonneg
  CHECK (total_cents >= 0) NOT VALID;

-- Step 2 (separate transaction): Scans table under SHARE UPDATE EXCLUSIVE (allows reads & writes!)
SET lock_timeout = '0';
SET statement_timeout = '0';
ALTER TABLE orders VALIDATE CONSTRAINT chk_orders_total_nonneg;
```

The same two-step pattern applies to `FOREIGN KEY` constraints and `SET NOT NULL` (via a `CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE` → `SET NOT NULL` → `DROP CONSTRAINT`, which lets PG 12+ skip the full scan during `SET NOT NULL`).

---

## Expand-and-contract pattern

To rename a column, change a column type (`int` → `bigint`), or split a column with zero downtime:

1. **Expand**: Add the new column (`user_id_v2 bigint`), add a lightweight `BEFORE INSERT OR UPDATE` trigger (or dual-write from app) keeping old & new columns in sync.
2. **Backfill**: Update existing rows in small keyset batches (1,000–10,000 rows per transaction, pausing briefly between batches so autovacuum and replication keep up).
3. **Verify & Switch**: Validate `NOT NULL` / indexes `CONCURRENTLY`, switch application reads/writes to the new column, stop dual-writing.
4. **Contract**: Drop the trigger and old column in a later deploy.

---

## Safe batched backfill template

Never run `UPDATE huge_table SET new_col = old_col;` in a single transaction — it locks all rows, bloats the table by 2x, spikes WAL/replication lag, and stalls autovacuum.

```sql
-- Run repeatedly from a script, committing after each batch (e.g., 5,000 rows, sleep 50-100ms):
WITH batch AS (
  SELECT id
  FROM orders
  WHERE new_col IS NULL
    AND id > $1
  ORDER BY id
  LIMIT 5000
)
UPDATE orders o
SET new_col = o.old_col
FROM batch b
WHERE o.id = b.id
RETURNING o.id;
```
