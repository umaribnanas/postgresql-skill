# Schema Design & Data Types

## Contents

- Primary keys & identity columns
- Timestamps & time zones
- Numeric, money & text types
- Constraints, `NULLS NOT DISTINCT`, & domains
- Generated columns
- Foreign keys & `ON DELETE` semantics
- Column ordering & alignment padding
- Declarative partitioning

---

## Primary keys & identity columns

Use SQL-standard `GENERATED ALWAYS AS IDENTITY` with `bigint`. Never use `serial`/`bigserial` on new tables (`serial` creates implicit sequence ownership/permission quirks and is harder to alter).

**Incorrect:**

```sql
CREATE TABLE invoices (
  id serial PRIMARY KEY
);
```

**Correct:**

```sql
CREATE TABLE invoices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY
);
```

For externally exposed IDs or distributed generation:
- Prefer **UUIDv7** (time-ordered, B-tree friendly, avoids random index page splits): native `uuidv7()` in PostgreSQL 18+, or generate UUIDv7 in app / `pg_uuidv7` / custom SQL function on PG ≤ 17, stored in native `uuid` (16 bytes — never `text` or `varchar(36)`).
- Keep internal FKs as `bigint` when maximum join/index density matters, optionally pairing with a `public_id uuid UNIQUE NOT NULL` for external APIs.

---

## Timestamps & time zones

Always use `timestamptz` (`timestamp with time zone`). PostgreSQL stores `timestamptz` as UTC microseconds internally (8 bytes, identical to `timestamp`) and converts cleanly according to `TimeZone`.

**Incorrect:**

```sql
created_at timestamp NOT NULL DEFAULT now()
```

**Correct:**

```sql
created_at timestamptz NOT NULL DEFAULT now()
```

---

## Numeric, money & text types

- **Money / exact decimals**: Use `numeric(p, s)` or integer minor units (`bigint` cents). Never use `real` / `double precision` (binary floating-point rounding errors) or Postgres `money` (locale-dependent formatting).
- **Strings**: Prefer `text` with a `CHECK` constraint if length-bounded. `varchar(n)` has zero performance or storage advantage over `text` in Postgres, and altering `varchar(n)` to a smaller length (or changing types) can force table rewrites, whereas `CHECK` constraints can be added/swapped with `NOT VALID` + `VALIDATE CONSTRAINT`.
- **Enums vs lookup tables / `CHECK`**:
  - Use `CHECK (status IN ('draft', 'open', 'closed'))` for small, relatively stable value sets — easy to migrate without locking.
  - Use a foreign-keyed lookup table when values have metadata, descriptions, or dynamic user/admin additions.
  - Native `CREATE TYPE ... AS ENUM` is compact (4 bytes), but removing or renaming values is awkward in older versions and requires `ALTER TYPE` (which cannot drop values cleanly).

---

## Constraints & `NULLS NOT DISTINCT`

Push invariants into the database:

```sql
CREATE TABLE coupons (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code       text NOT NULL,
  discount_pct smallint NOT NULL CHECK (discount_pct BETWEEN 1 AND 100),
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  deleted_at timestamptz,
  CHECK (ends_at > starts_at),
  CHECK (char_length(code) BETWEEN 3 AND 32)
);

-- PG 15+: enforce uniqueness even when deleted_at IS NULL
CREATE UNIQUE INDEX uq_coupons_code_active
  ON coupons (code, deleted_at) NULLS NOT DISTINCT;
```

For PG ≤ 14, use a partial unique index instead:

```sql
CREATE UNIQUE INDEX uq_coupons_code_active
  ON coupons (code) WHERE deleted_at IS NULL;
```

Use **domains** (`CREATE DOMAIN email_address AS text CHECK (VALUE ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$');`) when a validated scalar rule is shared across many tables.

---

## Generated columns

Use `GENERATED ALWAYS AS (...) STORED` (PG 12+; `VIRTUAL` added in PG 18) for derived columns that need indexing or consistent calculation without triggers:

```sql
ALTER TABLE articles
  ADD COLUMN search_vec tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'B')
  ) STORED;
```

---

## Foreign keys & `ON DELETE`

- PostgreSQL **does not** automatically create an index on the referencing (`child`) column of a foreign key. Always index FK columns unless the child table is tiny or never deleted/filtered by parent.
- Choose `ON DELETE` intentionally:
  - `ON DELETE RESTRICT` / `NO ACTION` (default) for financial/audit records.
  - `ON DELETE CASCADE` only for true owned child rows where cascading deletes won't lock millions of rows in one transaction.
  - `ON DELETE SET NULL` for optional references (e.g., `assigned_to`).
- Use `DEFERRABLE INITIALLY DEFERRED` sparingly for circular/self-referential batch inserts inside a transaction.

---

## Column ordering & alignment

PostgreSQL aligns fixed-width columns on CPU word boundaries (8-byte `bigint`/`timestamptz`/`uuid`? `uuid` is 1-byte aligned internally but 16 bytes; `int`/`date` 4-byte; `smallint` 2-byte; `boolean` 1-byte; varlena `text`/`jsonb` at the end). Placing 8-byte → 4-byte → 2-byte → 1-byte → variable-length columns avoids alignment padding waste on very wide, multi-billion-row tables (typically secondary to clarity on normal tables).

---

## Declarative partitioning

Partition large tables (typically > 50–100M rows or time-bounded retention) using `PARTITION BY RANGE (created_at)` or `LIST` / `HASH`:

```sql
CREATE TABLE events (
  id         bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id  bigint NOT NULL,
  created_at timestamptz NOT NULL,
  payload    jsonb NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE events_2026_12 PARTITION OF events
  FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');
```

**Rules for partitioned tables:**
- Every `PRIMARY KEY` and `UNIQUE` constraint on a partitioned table **must include all partition key columns**.
- Queries should include the partition key in `WHERE` to enable **partition pruning** (both planning-time and execution-time).
- Dropping old partitions (`DROP TABLE events_2025_01` or `ALTER TABLE events DETACH PARTITION ... CONCURRENTLY` in PG 14+) avoids expensive `DELETE` + `VACUUM` bloat.
