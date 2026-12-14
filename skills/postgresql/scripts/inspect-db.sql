-- Read-only PostgreSQL runtime diagnostics bundle
-- Usage: psql "$DATABASE_URL" -X -f skills/postgresql/scripts/inspect-db.sql

\pset pager off
\pset border 2

\echo '=== 1. Server Version & Uptime ==='
SELECT
  version() AS server_version,
  pg_postmaster_start_time() AS started_at,
  now() - pg_postmaster_start_time() AS uptime;

\echo '=== 2. Active & Idle-in-Transaction Sessions ==='
SELECT
  pid,
  usename,
  application_name,
  state,
  wait_event_type,
  wait_event,
  now() - xact_start AS xact_age,
  now() - query_start AS query_age,
  left(query, 100) AS query
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid()
  AND state <> 'idle'
ORDER BY xact_start NULLS LAST;

\echo '=== 3. Blocking Lock Chains ==='
SELECT
  blocked.pid AS blocked_pid,
  now() - blocked.query_start AS waiting_for,
  left(blocked.query, 80) AS blocked_query,
  blocker.pid AS blocker_pid,
  blocker.state AS blocker_state,
  left(blocker.query, 80) AS blocker_query
FROM pg_stat_activity blocked
CROSS JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS blocker_pid
JOIN pg_stat_activity blocker ON blocker.pid = blocker_pid
ORDER BY waiting_for DESC;

\echo '=== 4. Database Cache Hit Ratio & XID Age ==='
SELECT
  d.datname,
  round(100.0 * s.blks_hit / NULLIF(s.blks_hit + s.blks_read, 0), 2) AS cache_hit_pct,
  age(d.datfrozenxid) AS xid_age,
  2147483647 - age(d.datfrozenxid) AS remaining_xids
FROM pg_database d
JOIN pg_stat_database s ON s.datid = d.oid
WHERE d.datname = current_database();

\echo '=== 5. Tables with High Dead Tuples ==='
SELECT
  schemaname || '.' || relname AS table_name,
  n_live_tup,
  n_dead_tup,
  round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct,
  last_autovacuum,
  last_autoanalyze
FROM pg_stat_user_tables
WHERE n_dead_tup > 1000
ORDER BY n_dead_tup DESC
LIMIT 20;

\echo '=== 6. Invalid Indexes (from failed CONCURRENTLY builds) ==='
SELECT
  indrelid::regclass AS table_name,
  indexrelid::regclass AS index_name,
  indisvalid
FROM pg_index
WHERE NOT indisvalid;

\echo '=== 7. Potentially Unused Non-Unique Indexes (idx_scan = 0) ==='
SELECT
  s.schemaname || '.' || s.relname AS table_name,
  s.indexrelname AS index_name,
  pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size,
  s.idx_scan
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0
  AND NOT i.indisunique
  AND NOT i.indisprimary
ORDER BY pg_relation_size(s.indexrelid) DESC
LIMIT 20;
