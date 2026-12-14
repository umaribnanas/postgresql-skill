# PostgreSQL Agent Skill & Antigravity Plugin

A comprehensive, ORM-agnostic PostgreSQL skill and Antigravity plugin covering industry best practices across schema design, SQL/CRUD patterns, indexing, `EXPLAIN` query tuning, zero-downtime migrations, runtime diagnostics, security & RLS, and native PostgreSQL features.

## What's Included

- **`mcp_config.json`** — Attaches `@microsoft/postgres-mcp` (`postgresql-mcp`) over stdio via `pnpm` so agents can inspect live PostgreSQL schemas, run diagnostics, and explain plans safely without storing credentials in the repo.
- **`rules/AGENTS.md`** — Always-on concise PostgreSQL guardrails loaded when the Antigravity plugin is enabled.
- **`skills/postgresql/SKILL.md`** — Core PostgreSQL principles, critical rules, quick-reference patterns, and progressive links to deep guides.
- **`skills/postgresql/rules/`**:
  - `schema-and-types.md` — Modern data types (`bigint` identity, `timestamptz`, `numeric`, `text`, `uuid`, `jsonb`), constraints, generated columns, domains, and declarative partitioning.
  - `crud-and-sql.md` — Parameterized queries, `INSERT ... ON CONFLICT`, `MERGE`, `RETURNING`, CTEs, window functions, `LATERAL` joins, and keyset pagination.
  - `indexing.md` — B-tree, composite column order, partial/expression/covering (`INCLUDE`) indexes, GIN, GiST, BRIN, and `CONCURRENTLY`.
  - `query-tuning.md` — `EXPLAIN (ANALYZE, BUFFERS)`, sargability, join strategies, `pg_stat_statements`, and batching.
  - `migrations.md` — Expand-and-contract pattern, `lock_timeout`, `statement_timeout`, `NOT VALID` constraints, and safe backfills.
  - `diagnostics.md` — `pg_stat_activity`, lock trees, autovacuum & bloat, wraparound checks, buffer cache, and WAL/checkpoint tuning.
  - `security.md` — Least-privilege roles, Row-Level Security (RLS) performance & safety, `SECURITY DEFINER` + `search_path`, `scram-sha-256`, and TLS.
  - `advanced-features.md` — `JSONB`, Full-Text Search (`tsvector`), `SKIP LOCKED` job queues, `LISTEN`/`NOTIFY`, advisory locks, range/multirange types + exclusion constraints, and triggers.
  - `extensions.md` — UUID generation (`uuidv7()`, `gen_random_uuid()`, `uuid-ossp`, `pg_uuidv7`) and PostgreSQL extensions (`pg_stat_statements`, `pg_trgm`, `btree_gist`, `unaccent`, `citext`, `ltree`, `postgis`, `pgvector`, `pg_repack`, `pg_partman`, `pg_cron`, `hypopg`).
- **`skills/postgresql/scripts/inspect-db.sql`** — Read-only `psql` diagnostic script for locks, active queries, bloat, and index health.
- **`skills/postgresql/evals/evals.json`** — Evaluation cases for verifying agent compliance.

## Installation

### Via Skills CLI (`skills.sh`)

Using `pnpm`:

```bash
pnpm dlx skills add <owner>/postgresql-skill
```

Or globally:

```bash
pnpm dlx skills add <owner>/postgresql-skill -g
```

### Local Validation

```bash
pnpm validate
pnpm skills:list
```

### Live Database MCP Setup (Antigravity Plugin)

The plugin ships [mcp_config.json](./mcp_config.json) preconfigured with `@microsoft/postgres-mcp`. Credentials are **never** stored in `mcp_config.json` — register a local connection profile (stored in `~/.postgres-mcp/connections.yaml` and your OS keyring) using a least-privilege/read-only Postgres role:

```bash
pnpm dlx @microsoft/postgres-mcp connection add local "postgresql://readonly_user@localhost:5432/mydb"
pnpm dlx @microsoft/postgres-mcp connection set-password local
```

List configured profiles anytime with:

```bash
pnpm dlx @microsoft/postgres-mcp connection list
```
