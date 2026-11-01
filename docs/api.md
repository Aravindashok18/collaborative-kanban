# REST API reference

Base path: `/api`. All bodies are JSON. Every endpoint except `health`, `config` and `auth/*` needs
`Authorization: Bearer <accessToken>`.

Conventions that apply everywhere:

| Topic | Behaviour |
| --- | --- |
| Errors | `{ "error": { "code": "VERSION_CONFLICT", "message": "…", …extra } }` |
| Tenant scoping | The tenant is **never trusted from the client**. A tenant id in a path/query/body is only a claim that is checked against the caller's memberships. For tasks, boards and columns addressed by id, the owning tenant is read from the row itself. |
| Not yours | A task/board/column in a tenant you cannot access answers **404**, the same as an id that does not exist (no existence leak). A tenant id you cannot access answers **403 `TENANT_FORBIDDEN`**. |
| Wrong role | Inside a tenant you can access, a forbidden action answers **403 `FORBIDDEN`**. |
| Versions | Tasks carry `version`. Edits and moves send `expectedVersion`; a stale value answers **409 `VERSION_CONFLICT`** with the authoritative task in `error.current`. |
| Retries | `POST /tasks` and `PATCH /tasks/:id/move` accept an `Idempotency-Key` header (any string up to 100 chars). A retry returns the stored result with `Idempotent-Replayed: true` instead of writing twice. Reusing a key for a different request answers 422. |
| Validation | Zod schemas; failures answer **400 `VALIDATION_ERROR`** with `error.issues[]`. |

Roles: **Org Admin** (organization-level, works in every tenant of the organization), **Tenant Admin**, **Member**.
"Tenant Admin+" below means Tenant Admin or Org Admin. The live matrix is served at `GET /api/permissions`.

## Status codes

| Code | Meaning |
| --- | --- |
| 200 / 201 / 204 | OK / created / no content |
| 400 | Invalid input, or a reference (`boardId`, `columnId`, assignee) that is not valid inside this tenant (`INVALID_REFERENCE`) |
| 401 | Missing / invalid / expired token (`UNAUTHENTICATED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`) |
| 403 | Authenticated but not allowed (`FORBIDDEN`, `TENANT_FORBIDDEN`, `TENANT_MISMATCH`, `ASSIGN_FORBIDDEN`) |
| 404 | Not found, or not visible to you |
| 409 | `VERSION_CONFLICT`, `EMAIL_TAKEN`, `TENANT_EXISTS`, `ALREADY_MEMBER`, `LAST_ORG_ADMIN`, `COLUMN_NOT_EMPTY` |
| 410 | `TASK_DELETED`: the task was soft-deleted (the body carries it in `error.current`) |
| 422 | `IDEMPOTENCY_KEY_REUSED` |
| 429 | Too many login/registration attempts |
| 500 | Unexpected error (details are logged, not returned) |

## Service

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| GET | `/health` | none | `{ status: "ok", time }` |
| GET | `/config` | none | `{ demoMode: boolean }` |
| GET | `/permissions` | any user | role → list of permitted actions |

## Authentication

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| POST | `/auth/register` | `{ name, email, password }` (password ≥ 8 chars) | 201 `{ accessToken, user }` + refresh cookie. 409 `EMAIL_TAKEN` |
| POST | `/auth/login` | `{ email, password }` | 200 `{ accessToken, user }` + refresh cookie. 401 `INVALID_CREDENTIALS` (same message for unknown email and wrong password) |
| POST | `/auth/refresh` | none (uses the `kanban_rt` httpOnly cookie) | 200 `{ accessToken, user }`. 401 if the cookie is missing, expired or revoked |
| POST | `/auth/logout` | none | 204, clears the cookie |
| POST | `/auth/logout-all` | Bearer | 204. Invalidates every refresh token the user holds |
| GET | `/auth/me` | Bearer | `{ user, organizations: [{ id, name, role, tenants: [{ id, organizationId, name, role }] }] }`. The `role` of a tenant is the effective role there |

Access tokens live 15 minutes (HS256 JWT, claims: `sub`, `name`, `email`). The refresh token is a separate JWT in an
`httpOnly; SameSite=Lax` cookie scoped to `/api/auth`, valid 7 days.

## Organizations

| Method | Path | Role | Body / notes |
| --- | --- | --- | --- |
| POST | `/organizations` | any user | `{ name, firstTenantName? }`. The caller becomes its Org Admin. 201 |
| GET | `/organizations` | any user | `{ organizations: [...] }` the caller belongs to, with tenants |
| GET | `/organizations/:id` | member of the org | 404 for non-members |
| PUT | `/organizations/:id` | Org Admin | `{ name }` |
| DELETE | `/organizations/:id` | Org Admin | 204. Cascades to tenants, boards, tasks |
| GET | `/organizations/:id/members` | Org Admin | every membership in the org |
| POST | `/organizations/:id/members` | Org Admin | `{ email }` adds an Org Admin. 404 `USER_NOT_FOUND`, 409 `ALREADY_MEMBER` |

## Tenants (branches)

| Method | Path | Role | Body / notes |
| --- | --- | --- | --- |
| POST | `/tenants` | Org Admin of `organizationId` | `{ organizationId, name }`. 409 `TENANT_EXISTS`. 404 if you are not in that org |
| GET | `/tenants?organizationId=` | any user | only tenants you can access |
| GET | `/tenants/:tenantId` | any role in the tenant | 403 `TENANT_FORBIDDEN` otherwise |
| PUT | `/tenants/:tenantId` | Org Admin | `{ name }` |
| DELETE | `/tenants/:tenantId` | Org Admin | 204; connected sockets are evicted |
| GET | `/tenants/:tenantId/members` | any role in the tenant | tenant members plus the organization's Org Admins (`viaOrganization: true`) |
| POST | `/tenants/:tenantId/members` | Tenant Admin+ | `{ email, role: "member" \| "tenant_admin" }`. 404 `USER_NOT_FOUND`, 409 `ALREADY_MEMBER`. A Tenant Admin cannot grant `org_admin` (400) |
| GET | `/tenants/:tenantId/activity` | any role in the tenant | query `boardId?`, `before?` (ISO time), `limit?` (≤ 100, default 30); newest first |
| PUT | `/memberships/:id` | Tenant Admin+ | `{ role }`. Tenant-level memberships only |
| DELETE | `/memberships/:id` | Tenant Admin+ (tenant-level) / Org Admin (org-level) | 204. 409 `LAST_ORG_ADMIN`. The user's live sockets are removed from the room immediately |

## Boards and columns

| Method | Path | Role | Body / notes |
| --- | --- | --- | --- |
| GET | `/boards?tenantId=` | any role | boards with `taskCount` |
| POST | `/boards` | Tenant Admin+ | `{ tenantId, name, description?, columns?: string[] }`. Defaults to To Do / In Progress / Testing / Done. 201 includes `columns` |
| GET | `/boards/:id` | any role | 404 if not in your tenant |
| PUT | `/boards/:id` | Tenant Admin+ | `{ name?, description? }` |
| DELETE | `/boards/:id` | Tenant Admin+ | 204 |
| GET | `/boards/:id/snapshot` | any role | `{ board, columns, tasks, serverTime }`: everything the Kanban view needs; also used to resync after a reconnect |
| GET | `/boards/:id/columns` | any role | ordered columns |
| POST | `/columns` | Tenant Admin+ | `{ boardId, name, position? }` (1-based). Tenant is derived from the board |
| PUT | `/columns/:id` | Tenant Admin+ | `{ name?, position? }` |
| DELETE | `/columns/:id` | Tenant Admin+ | 204. 409 `COLUMN_NOT_EMPTY` if it still has tasks |

## Tasks

A task: `{ id, boardId, columnId, tenantId, title, description, assignedTo, assignee: {id,name}|null, priority, dueDate, labels, position, version, createdBy, createdAt, updatedAt, deletedAt }`.
`position` is a fractional ordering key: sort by `(position, id)`.

| Method | Path | Role | Body / notes |
| --- | --- | --- | --- |
| GET | `/tasks?boardId=…` or `?tenantId=…` | any role | extra filters `columnId`, `assignedTo`. Deleted tasks are excluded |
| POST | `/tasks` | any role | `{ boardId, columnId, title, description?, assignedTo?, priority?, dueDate?, labels? }`. Appended to the bottom of the column. The column must belong to the board, and the assignee must belong to the tenant (otherwise 400 `INVALID_REFERENCE`). Members may only assign themselves |
| GET | `/tasks/:id` | any role | |
| PUT | `/tasks/:id` | any role | `{ expectedVersion, title?, description?, assignedTo?, priority?, dueDate?, labels? }`. Partial update. 409 `VERSION_CONFLICT` if stale, 410 if deleted. A request that changes nothing returns the task without bumping the version |
| PATCH | `/tasks/:id/move` | any role | `{ columnId, afterId?, beforeId?, expectedVersion }`. See below |
| DELETE | `/tasks/:id` | Tenant Admin+ any task; Member only tasks they created | Soft delete. 200 with the task (`deletedAt` set). Idempotent |
| POST | `/tasks/:id/restore` | any role | Undo of a delete. 200 with the task |
| GET | `/tasks/:id/activity` | any role | history of one task |

### Moving a task

```http
PATCH /api/tasks/6f1c…/move
Content-Type: application/json
Authorization: Bearer …
Idempotency-Key: 3b1b…

{ "columnId": "a2c4…", "afterId": "77de…", "beforeId": "9c01…", "expectedVersion": 3 }
```

`afterId` / `beforeId` are the neighbours the card was dropped between, as the client saw them. The server places the
card at the midpoint of its neighbours' positions, so **one row is written** and concurrent reorders of different cards
never touch the same rows. If an anchor was moved or deleted in the meantime the server uses the other anchor, or falls
back to the bottom of the column. When two neighbours get too close to split, the column is renumbered in the same
transaction and a `column:reindexed` event is sent.

A move **across boards is refused** (400): a card keeps its board.

Response `200`: the updated task (`version` incremented). Conflict `409`:

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "This task was changed by someone else. Review the latest version.",
    "expectedVersion": 3,
    "current": { "id": "6f1c…", "columnId": "…", "version": 4, "title": "…" }
  }
}
```

## Quick check with curl

```bash
# log in and keep the token
TOKEN=$(curl -s localhost:4000/api/auth/login -H 'content-type: application/json' \
  -d '{"email":"arjun@abc.example","password":"Demo@1234"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')

curl -s localhost:4000/api/auth/me -H "Authorization: Bearer $TOKEN"
```
