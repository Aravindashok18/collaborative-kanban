# Test report

Environment of the last run: macOS, Apple M3, Node 25, PostgreSQL 18.6 (embedded), Chrome (headless).

How to reproduce:

```bash
npm run install:all && npm test            # 62 backend tests, ~12 s
npm run db:dev                             # (separate terminal) ...
SEED_DEMO=true npm run dev:api             # ... then API, web
npm run dev:web
cd e2e && npm install && npm run e2e       # 14 browser checks, needs a freshly seeded database
npm run bench                              # latency / fan-out numbers
```

## Backend: 62 / 62 passing (three consecutive runs)

Every test uses a real PostgreSQL, the real Express server and real Socket.IO clients. Each test file gets its own
throw-away database.

### `api.test.js`: 24 tests

| Group | What is checked |
| --- | --- |
| Authentication (5) | register / duplicate email / weak password; login with identical errors for unknown email and wrong password; missing, malformed, forged, expired and `alg: none` tokens are refused; a refresh token is not accepted as an access token; cookie refresh and "log out everywhere" revoking old refresh tokens; `/auth/me` returns only the user's organizations and effective roles |
| Tenant isolation (10) | a Hyderabad user gets 404 for **get / update / move / delete / restore / history of a Bangalore task**; a foreign id and a non-existent id answer identically; swapped `tenantId` gets 403 on boards, tenants, activity, members, tasks; contradicting `tenantId` gets `TENANT_MISMATCH`; cannot create tasks, read snapshots or add columns on a foreign board; a column of another board / tenant is rejected (400); cannot move a card to another board's column; cannot assign a foreign-tenant or foreign-organization user; an Org Admin of XYZ cannot read or create anything in ABC; an Org Admin sees every branch of their own organization; a user in two organizations sees each exactly as permitted |
| RBAC (5) | Member can work on cards but not administer, may assign only themselves and delete only their own; Tenant Admin manages boards/columns/members of their branch but cannot create tenants, rename tenants or grant `org_admin`, and cannot touch another branch; Org Admin manages tenants, organization and members; removing a membership removes access; the last Org Admin cannot be removed; a Tenant Admin cannot remove org-level members |
| CRUD / validation / activity (4) | rejected payloads (empty/oversized title, bad priority, impossible date, bad labels, missing `expectedVersion`, non-UUID ids); all task fields round-trip; no-op update does not bump version; soft delete and restore; non-empty column cannot be deleted; activity log lists `created, updated, moved, deleted` in order with correct actor, details and tenant |

### `concurrency.test.js`: 13 tests

| Group | What is checked |
| --- | --- |
| Optimistic locking (5) | two simultaneous edits at the same version: exactly one 200 and one 409 whose body carries the latest task, and only one write applied; stale edit rejected, retry on the new version keeps the earlier change; two simultaneous moves to different columns: one wins, all converge; edit vs delete gives 410, restore re-enables editing; simultaneous edit and delete never leaves a half-applied state |
| Ordering (5) | placing cards by neighbour anchors (between, top, across columns); fallback to the bottom when an anchor was moved away; 40 insertions at one spot exhaust the gap, trigger a renumber, and the final order and distinct ascending positions are still correct; 12 simultaneous moves into one column all succeed with distinct positions; 25 simultaneous creates get distinct positions |
| Idempotency (3) | a retried create returns the stored task and writes once; five parallel requests with one key create exactly one task; a key reused for a different request is refused (422); a retried move returns the stored result rather than a 409 |

### `realtime.test.js`: 13 tests

| Group | What is checked |
| --- | --- |
| Authentication and rooms (5) | connection refused without / with a bad / with a refresh token; a member joins their tenant; **a socket refused from a foreign tenant receives nothing** while changes happen there, including other organizations and malformed ids; there is no way to join a room by name; `board:view` accepts only boards of the joined tenant |
| Live sync (4) | create, update, move, delete and restore reach every socket of the tenant, in order, with correct payloads and activity events; a Bangalore socket receives none of it; failed validations / lost version races / refused moves broadcast nothing; a user in two tenants receives only the room they joined and switching leaves the old room; a reconnecting client receives nothing until it re-joins and then finds the missed change in the snapshot |
| Presence (2) | online/offline events; two tabs count once, the user stays online until the last tab closes; presence of one tenant never shows up in another; board-level "who is where" |
| Access changes (2) | removing a membership evicts the live socket (`access:revoked`), later events are not delivered and re-joining is refused; a socket is dropped when its token expires, kept alive by `auth:refresh`, and a token of another user is refused |

### `rls.test.js`: 12 tests

Row level security under the restricted role: a query with **no tenant filter** sees only one tenant; fetching a foreign
row by primary key returns nothing; update/delete of foreign rows affect 0 rows; inserting into another tenant is
rejected; no tenant context means no rows; password hashes are unreadable and the audit log cannot be modified or
deleted. Composite foreign keys: task→foreign-board column, task with a different tenant than its board, board with
a tenant of another organization, membership to a tenant of another organization, and the `org_admin` scope check.

## Browser end-to-end: 14 / 14 checks

`e2e/ui.e2e.mjs` drives real Chrome with genuine mouse movements and two isolated sessions (separate cookies and
sockets). It also produces the screenshots in this repository.

| Check | Result |
| --- | :---: |
| both users see each other online ("2 online") | pass |
| drag a card to another column with the real mouse; it persists after a reload | pass |
| the other user sees the move without reloading | pass |
| reorder within a column; both sessions agree | pass |
| undo puts a dragged card back in both sessions; redo re-applies it | pass |
| add a card from the column composer; it appears for the other user | pass |
| side-by-side live update | pass |
| conflicting edits: only the overlapping field (title) is a conflict, the other changes merge, Arjun's description survives | pass |
| activity drawer lists the live history | pass |
| a Member sees no admin controls, a Tenant Admin does | pass |
| members page lists the branch (including Org Admins), never other branches | pass |
| Org Admin sees the organization page and all branches; Tenant Admin has no such page | pass |
| a deep link to another branch's board shows "Board not available" | pass |
| phone viewport (390 px): no horizontal page scroll | pass |

Also checked by hand during development: network loss (API stopped) shows "Connection lost", and after the API came
back the board resynced and showed a change that had been made while the client was offline.

## Benchmark

`npm run bench` (Apple M3, 8 cores, one process, local PostgreSQL, no network latency):

| Scenario | Detail | p50 / total | p95 / rate |
| --- | --- | --- | --- |
| GET board snapshot (2000 cards) | 50 sequential | 14.2 ms | 18.0 ms |
| PATCH move (writes task, log, broadcast) | 200 sequential | 1.2 ms | 1.7 ms |
| 40 simultaneous moves into one column | 40 ok / 0 failed | 80.6 ms total | 496 moves/s |
| 20 clients edit one card at the same version | 1 won / 19 got 409 | - | - |
| one move broadcast to 200 connected sockets | time until delivered | 5.2 ms | 6.2 ms |

## Not tested

- Behaviour under real network latency, packet loss, or multiple API instances.
- Load beyond what is in the benchmark table; managed-database performance.
- Browsers other than Chrome; Safari and Firefox were not tried. Touch dragging was not tested on a physical device.
- The Render deployment configuration, unless a live link is stated in the README.
- Accessibility: keyboard dragging and ARIA labels are implemented, but no accessibility audit or screen-reader test was run.
