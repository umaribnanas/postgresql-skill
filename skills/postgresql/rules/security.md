# Security & Row-Level Security (RLS)

## Contents

- Role separation & least privilege
- Schema & `public` privileges (PG 15+)
- Row-Level Security (RLS) patterns & performance
- `SECURITY DEFINER` & `search_path` hardening
- Authentication, TLS & connection hygiene

---

## Role separation & least privilege

Never run application traffic as `postgres` (superuser) or as the schema/table owner role (which can run `DROP TABLE`, `ALTER TABLE`, and bypass RLS unless `FORCE ROW LEVEL SECURITY` is set).

Split into at least two roles:
1. **`app_migrator`** (owns schema/tables, runs DDL in CI/CD only).
2. **`app_runtime`** (`NOSUPERUSER NOCREATEDB NOCREATEROLE`, granted only `USAGE` on schema and `SELECT, INSERT, UPDATE, DELETE` on tables + `USAGE, SELECT` on sequences if needed).

```sql
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO app_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA app
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
```

*(Note: Since PostgreSQL 15, `PUBLIC` no longer has `CREATE` privilege on the `public` schema by default.)*

---

## Row-Level Security (RLS)

Use RLS for defense-in-depth multi-tenant isolation.

```sql
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
-- Optional: enforce RLS even on the table owner (never affects superusers/BYPASSRLS)
ALTER TABLE documents FORCE ROW LEVEL SECURITY;

CREATE POLICY documents_tenant_isolation ON documents
  FOR ALL
  TO app_runtime
  USING (tenant_id = (SELECT current_setting('app.current_tenant_id', true)::bigint))
  WITH CHECK (tenant_id = (SELECT current_setting('app.current_tenant_id', true)::bigint));
```

**Critical RLS rules:**
1. **Always wrap `current_setting(...)` or auth helper functions in `(SELECT ...)`** when the value is constant per statement! Without `(SELECT ...)`, PostgreSQL may evaluate the function for every row scanned instead of caching an `InitPlan` once per query.
2. **Always index RLS filter columns** (e.g., `tenant_id`).
3. **Set session variables transaction-locally (`SET LOCAL app.current_tenant_id = '...'` or `set_config('app.current_tenant_id', $1, true)`)** when using connection poolers like PgBouncer in transaction pooling mode — session-level `SET` leaks across pooled clients!
4. **Always include both `USING` (reads/updates/deletes) and `WITH CHECK` (inserts/updates)** so tenants cannot insert rows belonging to another tenant.

---

## `SECURITY DEFINER` & `search_path` hardening

A `SECURITY DEFINER` function runs with the privileges of the user who **created** it. Without pinning `search_path`, an attacker who can create objects in a schema ahead of `pg_catalog` (or `public`) can hijack operators or functions!

**Incorrect:**

```sql
CREATE FUNCTION get_user_role(uid bigint) RETURNS text
LANGUAGE sql SECURITY DEFINER AS $$
  SELECT role FROM users WHERE id = uid;
$$;
```

**Correct:**

```sql
CREATE FUNCTION app.get_user_role(uid bigint) RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT role FROM app.users WHERE id = uid;
$$;

REVOKE ALL ON FUNCTION app.get_user_role(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_user_role(bigint) TO app_runtime;
```

Always set `SET search_path = ''` (or explicit trusted schemas only) and fully schema-qualify every table, type, and operator inside `SECURITY DEFINER` functions.

---

## Authentication, TLS & connection hygiene

- Use `password_encryption = 'scram-sha-256'` (default in PG 14+) and `scram-sha-256` in `pg_hba.conf` — never `trust` or `md5` over networks.
- Enforce TLS (`hostssl` in `pg_hba.conf`) and verify certificates on clients (`sslmode=verify-full`).
- Use connection pooling (PgBouncer / built-in pool) for high-concurrency apps; Postgres spawns an OS process per connection, so thousands of idle connections degrade memory and context-switching.
- Never log raw bind parameters containing secrets/PII if `log_statement = 'all'` or `log_min_duration_statement` is enabled in shared log sinks without redaction.
