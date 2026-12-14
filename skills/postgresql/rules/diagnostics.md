# Runtime Diagnostics & Maintenance

## Contents

- Active queries & `idle in transaction`
- Lock contention & blocking chains
- Autovacuum, dead tuples & table bloat
- Transaction ID (XID) wraparound
- Buffer cache hit ratio & I/O
- Unused & bloated indexes

---

## Active queries & `idle in transaction`

Inspect running and stalled sessions via `pg_stat_activity`:

```sql
SELECT
  pid,
  usename,
  application_name,
  state,
  wait_event_type,
  wait_event,
  now() - xact_start AS xact_age,
  now() - query_start AS query_age,
  left(query, 120) AS query
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid()
ORDER BY xact_start NULLS LAST;
```

Watch out for **`idle in transaction`**: an open transaction doing nothing still holds back the global `xmin` horizon, preventing `VACUUM` from reclaiming dead tuples across the entire database. Configure `idle_in_transaction_session_timeout = '30s'` (or `'5min'`) in production.

---

## Lock contention & blocking chains

Use `pg_blocking_pids(pid)` to find exactly which session is blocking others:

```sql
SELECT
  blocked.pid AS blocked_pid,
  blocked.query AS blocked_query,
  now() - blocked.query_start AS waiting_for,
  blocker.pid AS blocker_pid,
  blocker.state AS blocker_state,
  blocker.query AS blocker_query
FROM pg_stat_activity blocked
CROSS JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS blocker_pid
JOIN pg_stat_activity blocker ON blocker.pid = blocker_pid;
```

To safely cancel a query first: `SELECT pg_cancel_backend(<pid>);`. Only terminate the connection if cancel doesn't clear it: `SELECT pg_terminate_backend(<pid>);`.

---

## Autovacuum, dead tuples & bloat

PostgreSQL MVCC writes new tuple versions on `UPDATE` and marks old versions dead on `UPDATE`/`DELETE`. `VACUUM` reclaims dead tuples for reuse (without shrinking the file on disk unless trailing pages are empty; `VACUUM FULL` rewrites the table under an **`ACCESS EXCLUSIVE`** lock — avoid in production and use `pg_repack` if disk compaction is required).

Default autovacuum triggers when dead tuples exceed `50 + 0.2 * reltuples`. On a 100M-row table, 20% = 20M dead tuples before autovacuum even starts! Tune hot tables explicitly:

```sql
ALTER TABLE jobs SET (
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0.005,
  autovacuum_vacuum_cost_limit = 1000
);
```

Check dead tuple ratios:

```sql
SELECT
  schemaname || '.' || relname AS table_name,
  n_live_tup,
  n_dead_tup,
  round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct,
  last_autovacuum,
  last_autoanalyze
FROM pg_stat_user_tables
WHERE n_dead_tup > 10000
ORDER BY n_dead_tup DESC
LIMIT 20;
```

---

## Transaction ID (XID) wraparound

PostgreSQL 32-bit XIDs wrap around at ~2 billion transactions. Autovacuum runs aggressive anti-wraparound freezes when `age(relfrozenxid)` crosses `autovacuum_freeze_max_age` (default 200M). Monitor headroom:

```sql
SELECT
  datname,
  age(datfrozenxid) AS xid_age,
  2147483647 - age(datfrozenxid) AS remaining_xids
FROM pg_database
ORDER BY age(datfrozenxid) DESC;
```

If `xid_age` climbs rapidly, check for long-running transactions, abandoned replication slots (`SELECT slot_name, active, xmin FROM pg_replication_slots;`), or stalled autovacuum workers.

---

## Buffer cache & unused indexes

- **Cache hit ratio** (OLTP workloads typically target >99%): check `blks_hit / NULLIF(blks_hit + blks_read, 0)` in `pg_stat_database` and `pg_statio_user_tables`.
- **Unused indexes**: Check `idx_scan = 0` in `pg_stat_user_indexes` (excluding `PRIMARY KEY`, `UNIQUE` constraints, and freshly created indexes; always verify across a full business cycle and check replicas too before dropping with `DROP INDEX CONCURRENTLY`).

See [scripts/inspect-db.sql](../scripts/inspect-db.sql) for a ready-to-run read-only diagnostic bundle.
