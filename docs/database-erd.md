# Database design

PostgreSQL. The authoritative definition is the SQL in [`database/migrations`](../database/migrations):

- [`001_init.sql`](../database/migrations/001_init.sql): tables, keys, indexes
- [`002_row_level_security.sql`](../database/migrations/002_row_level_security.sql): the second isolation layer

Editable diagram source: [`database-erd.mmd`](database-erd.mmd) (Mermaid). Exports:
[`database-erd.svg`](database-erd.svg) and [`database-erd.png`](database-erd.png).

```mermaid
erDiagram
    organizations ||--o{ tenants : "has branches"
    organizations ||--o{ memberships : "grants roles in"
    tenants ||--o{ memberships : "grants roles in"
    users ||--o{ memberships : "holds"
    tenants ||--o{ boards : "owns"
    boards ||--o{ columns : "has"
    columns ||--o{ tasks : "holds"
    boards ||--o{ tasks : "contains"
    users |o--o{ tasks : "assigned_to"
    tenants ||--o{ activity_logs : "records"
    users |o--o{ activity_logs : "performed"
    tenants ||--o{ idempotency_keys : "scopes"
    users ||--o{ idempotency_keys : "owns"
```

![ER diagram with all columns](database-erd.png)

## Tables

The eight tables required by the brief, plus `idempotency_keys` (retry safety) and `schema_migrations` (bookkeeping).

| Table | Purpose | Notes |
| --- | --- | --- |
| `organizations` | Parent company | |
| `tenants` | A branch of an organization | `UNIQUE (organization_id, name)` |
| `users` | Accounts | unique case-insensitive email, bcrypt hash, `token_version` |
| `memberships` | User ↔ organization/tenant with a role | `org_admin` rows have `tenant_id IS NULL`; others require it (CHECK) |
| `boards` | A project board | carries `organization_id` **and** `tenant_id` |
| `columns` | Status columns of a board | integer `position` |
| `tasks` | Cards | fractional `position`, `version`, soft delete |
| `activity_logs` | Audit trail | JSONB `details`, append-only for the application role |
| `idempotency_keys` | Stored result of a retried write | `PRIMARY KEY (user_id, key)` |

## Tenancy is enforced by the schema, not only by code

Every tenant-owned row carries `tenant_id`, and **composite foreign keys** make a cross-tenant reference impossible:

| Child | Foreign key | What it guarantees |
| --- | --- | --- |
| `tenants` | `UNIQUE (id, organization_id)` | target for the keys below |
| `memberships` | `(tenant_id, organization_id) → tenants (id, organization_id)` | a membership can't join a tenant of another organization |
| `boards` | `(tenant_id, organization_id) → tenants (id, organization_id)` | a board's organization matches its tenant's |
| `columns` | `(board_id, tenant_id) → boards (id, tenant_id)` | a column has the tenant of its board |
| `tasks` | `(board_id, tenant_id) → boards (id, tenant_id)` | a task has the tenant of its board |
| `tasks` | `(column_id, board_id) → columns (id, board_id)` | a task's column belongs to the task's own board |

So even a bug in application code cannot attach a Bangalore column to a Hyderabad task: PostgreSQL refuses the row.
[`backend/test/rls.test.js`](../backend/test/rls.test.js) tries each of these and expects the foreign-key error.

### Row level security (defence in depth)

All tenant data operations run in a transaction that executes

```sql
SET LOCAL ROLE kanban_app;                       -- restricted, non-owner role
SELECT set_config('app.tenant_id', '<uuid>', true);
```

and policies of the form `USING (tenant_id = current_setting('app.tenant_id', true)::uuid)` hide every other tenant's
rows. A query that forgets its `WHERE tenant_id = …` still returns only the current tenant. The role is also limited
to `SELECT, INSERT` on `activity_logs` (the audit trail cannot be rewritten) and cannot read `users.password_hash`.

The application-level checks remain the primary control; RLS is the safety net. It needs permission to create a
role: where a managed database does not allow that, the migration skips it, the API logs
`row level security inactive`, and everything else keeps working.

## Ordering tasks within a column

`tasks.position` is a `double precision` **fractional index**.

- Dropping a card between neighbours A and B writes **one row**: `position = (A + B) / 2`.
- Two people reordering different cards touch different rows, so they never conflict.
- Inserting at the end uses `max + 1000`; at the start, `min - 1000`.
- When two neighbours are closer than `1e-6` the column is renumbered `1000, 2000, …` inside the same transaction
  (rare: it takes ~30 insertions at exactly the same spot) and a `column:reindexed` event is broadcast.
- Ties (possible after an undo-delete) are broken by `id`, so every client sorts identically: `ORDER BY position, id`.
- The destination column row is locked (`SELECT … FOR UPDATE`) during a move/insert so concurrent writes into one
  column serialise instead of computing positions from the same stale neighbours.

Column order is a small integer `position` that is renumbered `1..n` on each change; columns are few and rarely edited.

## Concurrency control

`tasks.version` starts at 1 and increments on every successful write (edit, move, delete, restore).
Updates lock the row (`SELECT … FOR UPDATE`), compare the caller's `expectedVersion`, and also repeat the check in the
`UPDATE … WHERE version = $n`. A mismatch is a `409` carrying the current row. Soft delete (`deleted_at`) makes
"edit while someone deletes" well defined (`410`) and powers undo.

## Indexes

| Index | Serves |
| --- | --- |
| `tenants (organization_id)` | list an organization's branches |
| `memberships (user_id)`, `(tenant_id)`, `(organization_id)` | access checks on every request |
| unique partial `(user_id, tenant_id)` and `(user_id, organization_id) WHERE tenant_id IS NULL` | one membership per user per scope |
| `boards (tenant_id)` | list boards |
| `columns (board_id, position)`, `(tenant_id)` | load a board's columns in order |
| `tasks (tenant_id)` | RLS filter, tenant scans |
| `tasks (tenant_id, board_id) WHERE deleted_at IS NULL` | board snapshot |
| `tasks (column_id, position) WHERE deleted_at IS NULL` | neighbour lookup for moves |
| `tasks (assigned_to)` | "my cards" |
| `activity_logs (tenant_id, created_at DESC)`, `(tenant_id, board_id, created_at DESC)`, `(entity_type, entity_id, created_at DESC)` | feeds and per-card history |
| unique `lower(users.email)` | login and duplicate detection |

## Entity ↔ requirement map

| Brief | Where |
| --- | --- |
| Organization → Tenants → Boards | `organizations`, `tenants`, `boards` + composite FKs |
| All business data scoped by `tenant_id` | `boards`, `columns`, `tasks`, `activity_logs`, `idempotency_keys` |
| Efficient ordering of tasks | fractional `tasks.position` |
| Versioning for conflict handling | `tasks.version` |
| Activity logs per tenant | `activity_logs (tenant_id, …)`, written in the same transaction as the change |
