# Collaborative Kanban

A real-time Kanban board for organizations and their branches. Many people work on the same board at once, see each
other's changes instantly, and every branch's data stays strictly isolated from the others.

![Two browsers on the same board: one user drags a card and the other sees it move](screenshots/05-realtime-two-users.png)

*Two separate browser sessions. Arjun drags "Set Up CI Pipeline" to Testing; Priya's screen already shows it.*

**Live demo:** https://aravindashok18.github.io/collaborative-kanban/ (two people on one board; the React app and Express API
run in your browser on PGlite, and *About this demo* lists what differs from the full version)

**Run it:** [local setup](#11-installation-and-setup) takes about two minutes (no PostgreSQL install needed), or deploy your
own copy in one click:
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Aravindashok18/collaborative-kanban)

**Contents:**
[Problem](#2-the-business-problem) ·
[Features](#3-features) ·
[Stack](#4-technology-stack) ·
[Architecture](#5-system-architecture) ·
[Tenancy](#6-multi-tenant-architecture) ·
[RBAC](#7-role-based-access-control) ·
[Database](#8-database-design) ·
[Real-time](#9-real-time-communication) ·
[Concurrency](#10-concurrency-handling) ·
[Setup](#11-installation-and-setup) ·
[API](#14-api-documentation) ·
[Testing](#16-testing-and-validation) ·
[Limitations](#17-known-limitations)

## 1. Project overview

Think of *ABC Technologies* with branches in Hyderabad, Bangalore and Chennai. Each branch has its own people,
boards, cards and history. Employees create cards, assign them, drag them between columns and edit them together.
When one person moves a card, everyone viewing that board sees it immediately, while a Hyderabad employee can never
see or touch Bangalore's data.

## 2. The business problem

| Requirement | How it is met |
| --- | --- |
| Many organizations, each with several branches (tenants) | `organizations → tenants → boards → columns → tasks` |
| Strict isolation between branches and organizations | membership checks on every request, tenant-scoped queries, composite foreign keys, PostgreSQL row level security, tenant-scoped socket rooms |
| Roles | Org Admin, Tenant Admin, Member, enforced on the server |
| Live collaboration | Socket.IO, events broadcast only after the database commit |
| Two people editing at once | optimistic locking with `version`, `409` + merge UI |
| Flaky networks | automatic reconnect, re-join, and snapshot resync |

## 3. Features

**Core**
- Organization selector and branch (tenant) switcher, populated from what the server says you may access
- Kanban board with drag and drop across and within columns (mouse, touch and keyboard)
- Create, edit, delete cards: title, description, assignee, priority, due date, labels
- Task detail panel with per-card history
- Boards and columns (add, rename, delete) for admins; member management per branch; organization page for Org Admins
- Email + password auth, bcrypt, short-lived JWT access tokens and an httpOnly refresh cookie

**Advanced (all implemented)**
- **Presence** per branch, with "who is on this board"; several tabs of one person count once
- **Tenant-scoped WebSocket rooms**, authorized server-side on every join
- **Optimistic UI**: cards move instantly and are reconciled with the server's answer
- **Undo / redo** (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z): move, edit, create and delete
- **Activity log** per branch, per board and per card, written in the same transaction as the change
- **Conflict resolution**: automatic three-way merge of non-overlapping edits, a dialog only when two people changed the *same field*
- **Edge cases**: cross-tenant and cross-organization leakage, concurrent edits, drag-and-drop races, network recovery

![Dashboard](screenshots/02-dashboard.png)

## 4. Technology stack

| Layer | Choice | Why | Cost of the choice |
| --- | --- | --- | --- |
| Frontend | React 19, Vite, React Router, [dnd-kit](https://dndkit.com) | small, accessible drag and drop with keyboard and touch support | no global store library: board state is one reducer in `useBoard` |
| API | Node.js, Express 5, Zod | async errors handled natively, schema validation at the edge | single-threaded: CPU work would need workers |
| Database | PostgreSQL, raw SQL through `pg` | foreign keys, transactions, row locks, row level security and JSONB are all used | hand-written SQL instead of an ORM: more typing, but full control of locks and tenant filters |
| Realtime | Socket.IO | rooms, acknowledgements, reconnection, heartbeats out of the box | sticky sessions / Redis adapter needed to scale beyond one instance |
| Auth | JWT (HS256) + bcrypt | stateless access tokens; refresh in an httpOnly cookie | no per-token revocation (see limitations) |
| Tests | `node:test`, embedded PostgreSQL, Puppeteer | tests run against a *real* database, server and sockets | slower than mocks (~12 s for 62 tests) |

The brief suggests Prisma. I used plain SQL on purpose: tenant isolation depends on `SELECT … FOR UPDATE`, composite
foreign keys and `SET LOCAL ROLE`, which are clearer when written out and tested directly.

## 5. System architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React app<br/>optimistic state + dnd-kit]
  end
  subgraph Node["Node.js process"]
    REST[Express REST API<br/>auth → tenant check → role check → validation]
    SVC[Services<br/>transactions, locking, activity log]
    WS[Socket.IO<br/>tenant rooms, presence]
    PUB[publisher]
  end
  DB[(PostgreSQL<br/>composite FKs + RLS)]

  UI -- "HTTPS + Bearer" --> REST
  UI <-- "WebSocket" --> WS
  REST --> SVC
  SVC -- "SET LOCAL ROLE kanban_app<br/>+ app.tenant_id" --> DB
  SVC -- "after COMMIT" --> PUB
  PUB --> WS
```

**What happens when a card is dragged**

```mermaid
sequenceDiagram
  participant A as Browser A (Rahul)
  participant API as Express API
  participant DB as PostgreSQL
  participant IO as Socket.IO room (Hyderabad)
  participant B as Browser B (Priya)
  A->>A: move the card immediately (optimistic)
  A->>API: PATCH /tasks/:id/move {columnId, afterId, beforeId, expectedVersion}
  API->>API: verify token, resolve the card's tenant, check membership + role
  API->>DB: BEGIN, SET LOCAL ROLE, lock the card and the target column
  API->>DB: check version, compute position, UPDATE task, INSERT activity log
  DB-->>API: COMMIT
  API-->>A: 200 task (version + 1)
  API->>IO: task:moved, activity:new (after commit)
  IO-->>B: task:moved
  B->>B: apply if version is newer, highlight the card
```

Code map (`backend/src`):

| Folder | Responsibility |
| --- | --- |
| `routes/` | endpoints and the middleware chain for each |
| `middleware/` | authentication, tenant resolution, role check, validation, errors |
| `controllers/` | HTTP in/out only |
| `services/` | business logic, SQL, transactions, activity records |
| `lib/` | permission matrix, tokens, idempotency, unit of work (publish after commit) |
| `sockets/` | Socket.IO server, presence tracker, publisher |
| `config/`, `db/` | environment, pool and tenant transactions, migrations, seed |

## 6. Multi-tenant architecture

**Why organization and tenant are separate.** An organization is the customer (the company); a tenant is one of its
branches. People, boards and history belong to a *branch*, because that is the unit that must be isolated. The
organization exists to group branches and to give an Org Admin authority over all of them.

**How `tenant_id` is assigned.** Never from the client. A board gets the tenant of the membership that created it.
Columns and tasks get the tenant of their board. The client can send a `tenantId`, but it is treated as a *claim*.

**How it is validated, in four independent layers**

1. **Identity → membership.** Each request resolves the caller's *effective role in that tenant* from the
   `memberships` table (a tenant membership, or an organization-level Org Admin membership of the same organization).
   No membership, no access.
2. **Entities are resolved server-side.** For `/tasks/:id`, `/boards/:id`, `/columns/:id` the server reads the row's
   own `tenant_id`, then checks membership for *that* tenant. A tenant id in the request body or query that disagrees
   is refused (`TENANT_MISMATCH`). An id belonging to a tenant you cannot access answers **404**, identical to an id
   that does not exist, so ids cannot be probed.
3. **Schema.** Composite foreign keys make cross-tenant parent/child links impossible, and cross-boundary references in
   a request (a column of another board, an assignee from another branch) are rejected with `400 INVALID_REFERENCE`.
4. **Row level security.** Tenant data is read and written under a restricted database role with `app.tenant_id` set,
   so a query that forgot its `WHERE tenant_id` would still see one tenant.

**WebSocket rooms** are named `tenant:<uuid>`. Clients cannot choose a room: `tenant:join` checks membership in the
database every time, and revoking a membership evicts live sockets immediately. See
[docs/websocket.md](docs/websocket.md).

**An Org Admin works in every branch of *their own* organization** (a deliberate design decision, documented in the
matrix below). They have no access to any other organization.

**Tested attacks** (all in [`backend/test`](backend/test)): swapping the tenant id on every endpoint; reading, editing,
moving, deleting and restoring a foreign task by id; creating a task on a foreign board; pointing a task at a foreign
column; assigning a foreign user; joining a foreign socket room and spying on events; keeping a socket alive after
losing membership; a user in two organizations seeing only what each membership allows; direct SQL against the
database under the restricted role.

## 7. Role-based access control

| Capability | Org Admin | Tenant Admin | Member |
| --- | :---: | :---: | :---: |
| See boards, cards, activity of their branch | ✓ (all branches of the org) | ✓ | ✓ |
| Create, edit, move cards | ✓ | ✓ | ✓ |
| Assign cards to anyone in the branch | ✓ | ✓ | only to themselves |
| Delete cards | any | any | only ones they created |
| Create, edit, delete boards and columns | ✓ | ✓ | |
| Add / remove / change branch members | ✓ | ✓ (cannot grant Org Admin) | |
| Create, rename, delete branches | ✓ | | |
| Manage organization settings and Org Admins | ✓ | | |

The matrix lives in one file ([`lib/permissions.js`](backend/src/lib/permissions.js)) and is served at
`GET /api/permissions`. The UI hides what you cannot do, but **hiding is cosmetic**: every route re-checks, and the tests
call the endpoints directly as each role.

## 8. Database design

Eight required tables plus `idempotency_keys`. Full explanation, ER diagram, indexes and ordering strategy:
**[docs/database-erd.md](docs/database-erd.md)**.

![ER diagram](docs/database-erd.png)

Highlights:
- every tenant-owned table has `tenant_id`, protected by composite foreign keys
- tasks use a **fractional `position`**, so a drop writes one row and concurrent reorders never collide
- `tasks.version` for optimistic locking; soft delete for undo
- `activity_logs` is append-only for the application role

## 9. Real-time communication

Socket.IO on the API's port. Authenticated at the handshake, authorized per tenant on `tenant:join`, one tenant room per
socket. Events: `task:created|updated|moved|deleted|restored`, `column:*`, `board:*`, `activity:new`,
`presence:update|online|offline`, `access:revoked`. **Events are published after the database commit**, never before.

- **Presence** is per socket, grouped per user: two tabs = one person, offline only when the last tab closes.
- **Heartbeat** `pingInterval` 8 s / `pingTimeout` 7 s detects dropped clients in ~15 s.
- **Network recovery**: the client shows "Connection lost", Socket.IO reconnects, the app re-joins the room (membership is
  re-checked) and refetches the board snapshot, because missed events are not replayed.
- **Sockets cannot outlive their token**: the client sends `auth:refresh` with each renewed token.

Full protocol and payloads: **[docs/websocket.md](docs/websocket.md)**.

![Activity feed](screenshots/07-activity.png)

## 10. Concurrency handling

| Scenario | What happens |
| --- | --- |
| Two people edit **different fields** of one card | the second save gets `409`, the client merges the non-overlapping fields automatically and retries. Both changes survive. |
| Two people edit the **same field** | `409`, then a dialog shows "their version / your version" for *only* the conflicting fields. |
| Two people **move the same card** at once | the first commit wins; the second gets `409`. If the card was only *edited* meanwhile the client silently retries on the new version; if it was *moved elsewhere* the move is cancelled and the card shows its real place. |
| Two people **reorder different cards** | each writes only its own row (midpoint position), so both succeed and the order stays consistent. |
| **Edit vs delete** | the editor gets `410 TASK_DELETED`; delete always wins; undo restores. |
| Network retry of a create or move | `Idempotency-Key` makes the retry return the stored result instead of repeating the write. |
| Drag while the column changes underneath | the drop is described as "between card X and card Y"; if an anchor vanished the server falls back to the other anchor or the bottom. |

Mechanics: row lock (`SELECT … FOR UPDATE`) + `expectedVersion` check + `UPDATE … WHERE version = $n`, inside one
transaction with the activity record. The UI applies server events only if their version is not older than its own, and
keeps tombstones so a late update cannot resurrect a deleted card.

![Conflict dialog](screenshots/06-conflict-dialog.png)

## 11. Installation and setup

Requirements: **Node.js 22+**. PostgreSQL is optional locally (an embedded one is included for development).

```bash
git clone https://github.com/Aravindashok18/collaborative-kanban.git
cd collaborative-kanban
npm run install:all
```

Start a database, either the bundled one or your own PostgreSQL:

```bash
npm run db:dev            # real PostgreSQL on :5433, data in backend/.pgdata (leave it running)
```

Configure and start (new terminals):

```bash
cp .env.example backend/.env       # then edit backend/.env and set SEED_DEMO=true to load the demo accounts
npm run dev:api                    # API + sockets on http://localhost:4000 (runs migrations)
npm run dev:web                    # React app on http://localhost:5173
```

Open <http://localhost:5173>. With `SEED_DEMO=true` the login page lists the demo accounts.

> Port 5000 is avoided on purpose: macOS AirPlay Receiver occupies it.

### Demo data

Everyone shares the password `Demo@1234` (public demo data only):

| User | Organization | Branch | Role |
| --- | --- | --- | --- |
| rahul@abc.example | ABC Technologies | all branches | Org Admin |
| priya@abc.example | ABC Technologies | Hyderabad | Tenant Admin |
| arjun@abc.example | ABC Technologies | Hyderabad | Member |
| sneha@abc.example | ABC Technologies | Bangalore | Tenant Admin |
| vikram@abc.example | ABC Technologies | Bangalore | Member |
| kiran@xyz.example | XYZ Solutions **and** ABC Technologies | Mumbai (XYZ), Chennai (ABC) | Member in both |
| meera@xyz.example | XYZ Solutions | all branches | Org Admin |

ABC has Hyderabad, Bangalore, Chennai; XYZ has Mumbai and Pune; 7 boards and 28 cards in total.
**To see live collaboration, sign in as two users in two different browsers** (or one normal and one private
window; cookies are shared between ordinary tabs of one browser). Try: drag a card in one window, edit the same card
in both, then switch branches.

## 12. Environment variables

See [`.env.example`](.env.example). The essentials:

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres:postgres@localhost:5433/collaborative_kanban` | PostgreSQL connection string |
| `DATABASE_SSL` | `false` | `true` for managed databases that require TLS |
| `JWT_SECRET` | dev fallback (warns) | **required in production**, ≥ 32 characters (`openssl rand -hex 32`) |
| `PORT` | `4000` | HTTP + WebSocket port |
| `STATIC_DIR` | empty | serve the built frontend from this directory (single-origin deployment) |
| `CLIENT_ORIGIN` | empty | allowed browser origins when the frontend is on another domain |
| `ENABLE_RLS` | `true` | row level security layer (needs permission to create a role) |
| `SEED_DEMO` | `false` | load the public demo organizations on first start |

Secrets are never committed (`.env` is git-ignored).

## 13. Running the application

| Command | What it does |
| --- | --- |
| `npm run db:dev` | local PostgreSQL |
| `npm run migrate` | apply `database/migrations/*.sql` (also done on every API start, behind an advisory lock) |
| `npm run seed` | load demo data into an empty database |
| `npm run dev:api` / `dev:web` | development servers (the Vite dev server proxies `/api` and `/socket.io`) |
| `npm run build && npm start` | production: builds the React app, the API serves it on one origin |
| `npm test` | 62 backend tests |
| `npm run bench` | latency and fan-out benchmark |
| `npm run e2e` | browser test in real Chrome (needs the app running on a freshly seeded database) |

### Deploying

[`render.yaml`](render.yaml) is a Render blueprint: one web service (API + built React app on one origin, so the
httpOnly refresh cookie needs no CORS) and one PostgreSQL database. *New → Blueprint →* select this repository.
`JWT_SECRET` is generated automatically. Remove `SEED_DEMO` for anything beyond a demo: it publishes known passwords.
Free Render instances sleep after inactivity, so the first request can take about a minute, and the free database
expires after 30 days.

> **Status:** the blueprint has not been deployed yet, so it is **untested on Render**. The same production build and
> start command (`npm run build`, `npm start`, `STATIC_DIR`, `NODE_ENV=production`) *were* verified from a fresh clone
> against an empty PostgreSQL, including login, WebSocket presence and session restore in real Chrome.

## 14. API documentation

Complete reference with roles, bodies, responses and error codes: **[docs/api.md](docs/api.md)**.

| Area | Endpoints |
| --- | --- |
| Auth | `POST /auth/register · login · refresh · logout · logout-all`, `GET /auth/me` |
| Organizations | `POST/GET /organizations`, `GET/PUT/DELETE /organizations/:id`, members |
| Tenants | `POST/GET /tenants`, `GET/PUT/DELETE /tenants/:tenantId`, members, activity |
| Memberships | `PUT/DELETE /memberships/:id` |
| Boards | `POST/GET /boards`, `GET/PUT/DELETE /boards/:id`, `GET /boards/:id/snapshot` |
| Columns | `POST /columns`, `PUT/DELETE /columns/:id` |
| Tasks | `POST/GET /tasks`, `GET/PUT/DELETE /tasks/:id`, `PATCH /tasks/:id/move`, `POST /tasks/:id/restore` |

## 15. WebSocket events

**[docs/websocket.md](docs/websocket.md)** covers authentication, room authorization, every event payload,
acknowledgements and reconnection behaviour.

## 16. Testing and validation

Everything runs against a real PostgreSQL (embedded), the real HTTP server and real Socket.IO clients. No mocks.
Details in [docs/test-report.md](docs/test-report.md).

| Suite | Tests | Covers |
| --- | :---: | --- |
| `api.test.js` | 24 | auth and tokens (expired, forged, unsigned, wrong type), tenant isolation on every operation, org isolation, two-org users, RBAC per role, validation, CRUD, activity log |
| `concurrency.test.js` | 13 | simultaneous edits/moves (one wins, one 409), edit vs delete, ordering by anchors, gap exhaustion and renumbering, 25 parallel inserts, idempotent retries |
| `realtime.test.js` | 13 | handshake auth, refused room joins, no leakage to other tenants, events after commit only, reconnect + resync, presence with several tabs, access revoked while connected, token expiry |
| `rls.test.js` | 12 | row level security under the restricted role, composite foreign key rejections |
| `e2e/ui.e2e.mjs` | 14 | real mouse drags in Chrome, two sessions see each other, undo/redo, composer, conflict merge dialog, role-dependent UI, deep-link refusal, no horizontal scroll on a phone viewport |

Last run: **62 / 62 backend tests** (three consecutive runs, about 12 s each) and **14 / 14 browser checks**.

### Measured performance

`npm run bench`: Apple M3 (8 cores), one Node process, local PostgreSQL 18, no network latency.

| Scenario | Result |
| --- | --- |
| `GET` board snapshot with 2,000 cards | p50 14 ms, p95 18 ms |
| `PATCH` move (writes task and activity log, broadcasts) | p50 1.2 ms, p95 1.7 ms (200 sequential) |
| 40 simultaneous moves into one column | all 40 succeeded in 81 ms |
| 20 clients edit one card at the same version | 1 succeeded, 19 got `409` |
| One move broadcast to 200 connected sockets | delivered to all in about 5 ms |

This is a smoke test of the design on one machine, **not a capacity claim**. It says nothing about production load,
network latency, several instances or managed-database performance.

## 17. Known limitations

Honest list of what this prototype does not do:

- **Single instance.** Rooms and presence live in one Node process. Scaling out needs the Socket.IO Redis adapter and
  shared presence; neither is implemented.
- **Refresh tokens are stateless.** There is no rotation or per-device revocation; "log out everywhere" bumps a
  version on the user. Access tokens last 15 minutes.
- **Members must register first.** There are no email invitations; an admin adds an existing account by email.
- **Undo/redo is per browser session.** It is not persisted and not shared; it re-sends the inverse operation, so it
  can be refused if someone changed the card meanwhile.
- **Row level security needs `CREATE ROLE`.** Where the database does not allow it the layer is skipped (logged) and the
  application-level checks still apply.
- **No pagination of cards.** A board snapshot loads every live card (fast at 2,000 cards, untested far beyond).
- **Soft-deleted cards are never purged.**
- **Rate limiting is in memory** (login and registration), so it is per instance.
- **Columns cannot be reordered by dragging** in the UI (the API supports `position`).
- **No automated component tests** for the frontend; it is covered by the browser test above.
- **The optional Python / agentic-AI service from the brief is not built.**
- **Deployment configuration is provided but I have only verified the app locally** (see the status note at the end
  of the deployment section if a live link is listed).
- Tested on PostgreSQL 18.6 and Node 25; the SQL uses nothing newer than PostgreSQL 13 (`gen_random_uuid()`), but older
  versions were not tried.

## 18. Future enhancements

Redis adapter and shared presence; refresh-token rotation with a session table; email invitations; drag to reorder
columns; card comments and attachments; cursor pagination for very large boards; a retention job for deleted cards;
the read-only AI assistant sketched in the brief (allow-listed tools over the same tenant-scoped services).

## Repository layout

```
backend/    Express + Socket.IO API, services, tests, benchmark
frontend/   React app
database/   SQL migrations (schema + row level security)
docs/       API, WebSocket, database design, test report, ER diagram
e2e/        browser end-to-end test + README screenshots
screenshots/
render.yaml deployment blueprint
```
