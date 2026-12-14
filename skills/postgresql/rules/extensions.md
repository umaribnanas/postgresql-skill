# UUIDs & PostgreSQL Extensions

## Contents

- UUID generation across PostgreSQL versions
- UUIDv7 vs UUIDv4 vs `bigint` identity
- Core & contrib extensions
- Major ecosystem extensions
- Operational & security rules for extensions

---

## UUID generation across PostgreSQL versions

Always store UUIDs in the native 16-byte `uuid` column type — never `text` or `varchar(36)`.

| Version / Source | Function | UUID Version | Extension Required? | Notes |
| --- | --- | --- | --- | --- |
| **PG 18+** | `uuidv7()` | v7 (time-ordered) | No (core) | **Preferred** when using UUID primary keys; B-tree friendly |
| **PG 13+** | `gen_random_uuid()` | v4 (random) | No (core) | Built-in CSPRNG; prefer over `uuid-ossp` for v4 |
| **PG ≤ 17 (v7)** | `pg_uuidv7` (`uuid_generate_v7()`) or app-generated | v7 (time-ordered) | `pg_uuidv7` (if available) | Generate in app or via `pg_uuidv7` / SQL function when PG < 18 |
| **Legacy / v1 / v3 / v5** | `uuid_generate_v1mc()`, `uuid_generate_v5()` | v1 / v3 / v5 | `uuid-ossp` | Only needed for deterministic namespace UUIDs (v5) or legacy v1 |

```sql
-- PG 13+ built-in UUIDv4 default (no extension needed):
CREATE TABLE api_keys (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id  uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- PG 18+ built-in time-ordered UUIDv7 primary key:
CREATE TABLE events (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  payload    jsonb NOT NULL
);
```

### UUIDv7 vs UUIDv4 vs `bigint`

- **UUIDv4 (`gen_random_uuid()`)** is completely random, which causes random B-tree leaf page splits, lower buffer cache locality, and higher WAL generation on high-insert primary keys.
- **UUIDv7** embeds a millisecond timestamp prefix, keeping inserts monotonic at the right edge of the B-tree (similar to `bigint` locality) while remaining globally unique.
- **Hybrid pattern**: Use `bigint GENERATED ALWAYS AS IDENTITY` for internal PKs/FKs (8 bytes, dense joins) and `public_id uuid DEFAULT gen_random_uuid() UNIQUE` for external APIs.

---

## Core & contrib extensions

Check what is available on your server or managed provider before assuming an extension exists:

```sql
SELECT name, default_version, installed_version, comment
FROM pg_available_extensions
ORDER BY name;
```

| Extension | Purpose | When to Use / Notes |
| --- | --- | --- |
| **`pg_stat_statements`** | Tracks execution counts, timings, and buffer I/O for normalized SQL | Essential on every production DB; requires `shared_preload_libraries` |
| **`pg_trgm`** | Trigram matching & `GIN`/`GiST` indexes | Fast `ILIKE '%term%'` and typo-tolerant `similarity()` |
| **`unaccent`** | Strips diacritics (`café` → `cafe`) | Combine with FTS configurations or an `IMMUTABLE` SQL wrapper for indexing |
| **`btree_gist`** | Allows B-tree data types inside `GiST` indexes | Required for `EXCLUDE USING gist (room_id WITH =, during WITH &&)` |
| **`btree_gin`** | Allows B-tree scalar columns inside `GIN` indexes | Useful for combining scalar filters with `jsonb`/`tsvector` in one GIN index |
| **`pgcrypto`** | `digest()`, `hmac()`, `crypt()`, `gen_random_bytes()` | Use `gen_random_uuid()` from core PG 13+ instead; prefer app-side Argon2id/scrypt for passwords |
| **`citext`** | Case-insensitive text type | Convenient for emails/handles, though `lower(col)` expression indexes or ICU nondeterministic collations avoid type-casting surprises |
| **`ltree`** | Hierarchical tree labels (`Top.Science.Astronomy`) | Category trees, org hierarchies, path prefix/ancestor queries with `GiST` |
| **`hstore`** | Flat `text -> text` key-value store | Legacy; prefer `jsonb` for all new schemas |
| **`intarray`** | Fast operators and `GIN`/`GiST` indexes for `integer[]` | Large tag/ID set intersection queries on `int4[]` |
| **`postgres_fdw`** | Foreign Data Wrapper for remote PostgreSQL servers | Cross-database queries (watch pushdown & network latency) |
| **`pg_prewarm`** | Preloads table/index pages into `shared_buffers` or OS cache | Fast warm-up after planned restarts/failovers |

---

## Major ecosystem & operational extensions

| Extension | Purpose | Notes |
| --- | --- | --- |
| **`postgis`** | Geospatial types (`geometry`, `geography`), spatial `GiST` indexes, distance/polygon ops | Industry standard for GIS, geofencing, and routing |
| **`pgvector`** | Vector embeddings (`vector`, `halfvec`), `HNSW` & `IVFFlat` indexes | Semantic/AI similarity search inside Postgres alongside relational filters |
| **`pg_repack`** | Rebuilds bloated tables & indexes online without `ACCESS EXCLUSIVE` lock | Safe production alternative to `VACUUM FULL` |
| **`pg_partman`** | Automated creation and retention drop of declarative partitions | Essential for high-volume time-series partitioned tables |
| **`pg_cron`** | Runs scheduled SQL/maintenance jobs inside Postgres | Requires `shared_preload_libraries`; restrict job creation to trusted roles |
| **`pgaudit`** | Detailed compliance audit logging of DDL/DML | High log volume — scope `pgaudit.log` carefully |
| **`hypopg`** | Creates hypothetical indexes in memory only | Test whether the planner would use an index via `EXPLAIN` with zero disk/write cost |
| **`auto_explain`** | Logs `EXPLAIN (ANALYZE, BUFFERS)` automatically for slow queries | Enable `auto_explain.log_min_duration` (e.g. `'500ms'`) for diagnosing transient slow plans |

---

## Operational & security rules for extensions

1. **Install relocatable extensions into a dedicated schema** (not `public`) to keep schemas tidy and protect `search_path`:

```sql
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
```

2. **Check managed provider allowlists**: Cloud providers (RDS, Aurora, Cloud SQL, Neon, Supabase, Azure) restrict `shared_preload_libraries` and C-extension installation to pre-vetted allowlists.
3. **Never blindly run `CASCADE`** without checking which dependent extensions are being installed.
4. **Keep extension versions current** during major Postgres upgrades via `ALTER EXTENSION <name> UPDATE;`.
