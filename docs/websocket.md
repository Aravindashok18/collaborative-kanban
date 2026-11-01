# WebSocket reference (Socket.IO)

The realtime server shares the HTTP port with the API (path `/socket.io`). Clients connect, authenticate with their
access token, join **one tenant room**, and then receive events for that tenant only.

```js
import { io } from 'socket.io-client';

const socket = io({
  auth: (cb) => cb({ token: getAccessToken() }), // evaluated on every (re)connect
});

socket.on('connect', async () => {
  const ack = await socket.emitWithAck('tenant:join', { tenantId });
  if (ack.ok) refetchBoardSnapshot(); // always resync after (re)joining
});
socket.on('task:moved', ({ task, actor }) => applyToLocalState(task));
```

## Security model

| Concern | How it is handled |
| --- | --- |
| Who may connect | The handshake must carry a valid **access** token (`auth.token`). Missing/invalid → `connect_error` with message `UNAUTHENTICATED`, `INVALID_TOKEN` or `TOKEN_EXPIRED`. A refresh token is rejected. |
| Who may listen | A socket receives **nothing** until it joins a room, and `tenant:join` re-checks the user's membership **in the database** on every call (including after every reconnect). The client cannot pick room names; there is no handler that joins an arbitrary room. |
| Cross-tenant leakage | Rooms are named `tenant:<uuid>`; every event is emitted to exactly one such room after the database commit. A socket is in at most one tenant room, so switching branch leaves the previous room. |
| Access removed while connected | Removing a membership (or deleting the tenant/organization) evicts the user's sockets from the room immediately and sends `access:revoked`. Re-joining is refused. |
| Token lifetime | A socket cannot outlive its token. The client sends `auth:refresh` with each renewed access token; otherwise the server emits `auth:expired` and disconnects at expiry. |
| Dead connections | Heartbeat: `pingInterval` 8 s, `pingTimeout` 7 s, so a dropped client is detected in about 15 s and removed from presence. |
| Committed state only | Events are published **after** the database transaction commits. A failed validation, lost version race or rollback broadcasts nothing. |

## Client → server

Every client event takes an optional acknowledgement callback.

| Event | Payload | Ack |
| --- | --- | --- |
| `tenant:join` | `{ tenantId }` | `{ ok: true, tenantId, role, users: Presence[], serverTime }` or `{ ok: false, code, message }` with code `VALIDATION_ERROR`, `TENANT_FORBIDDEN`, `INTERNAL_ERROR` |
| `tenant:leave` | `{}` | `{ ok: true }` |
| `board:view` | `{ boardId }` or `{ boardId: null }` | `{ ok: true }`, or `{ ok: false, code: "NOT_JOINED" \| "NOT_FOUND" }`. Only boards of the joined tenant are accepted. Used for the "who is on this board" presence |
| `auth:refresh` | `{ token }` (a new access token of the **same user**) | `{ ok: true }` or `{ ok: false, code: "INVALID_TOKEN" }` |

## Server → client

Every payload also contains `tenantId`. `actor` is `{ id, name, email }` of the user who caused the change.

### Tasks and board structure

| Event | Payload | Meaning |
| --- | --- | --- |
| `task:created` | `{ task, actor }` | New card |
| `task:updated` | `{ task, changed: string[], actor }` | Fields changed (`changed` lists them) |
| `task:moved` | `{ task, from: { columnId }, to: { columnId }, actor }` | Moved or reordered |
| `task:deleted` | `{ taskId, boardId, version, actor }` | Soft-deleted |
| `task:restored` | `{ task, actor }` | Undo of a delete |
| `column:reindexed` | `{ boardId, columnId, positions: [{ id, position }] }` | Rare: a column was renumbered; apply positions only |
| `column:created` / `column:updated` / `column:deleted` | `{ boardId, columns, columnId, actor }` | `columns` is the full, ordered list |
| `board:created` / `board:updated` | `{ board, actor }` | |
| `board:deleted` | `{ boardId, actor }` | |
| `tenant:updated` | `{ tenant }` | Branch renamed |
| `members:changed` | `{}` | Re-fetch the member list |
| `activity:new` | `{ entry }` | A line of the activity log (same shape as `GET …/activity`) |

Clients apply a task event only if `task.version` is **not older** than what they hold, so late or duplicated events are
harmless. A `task:deleted` leaves a tombstone so an older `task:updated` cannot resurrect the card.

### Presence

| Event | Payload |
| --- | --- |
| `presence:update` | `{ users: [{ id, name, connections, boardIds: string[] }] }`: the full online list for the tenant |
| `presence:online` | `{ user: { id, name } }`: a person's **first** connection in this tenant |
| `presence:offline` | `{ user: { id, name } }`: a person's **last** connection closed |

Presence is tracked per socket and grouped per user, so two open tabs show as one person with `connections: 2`, and they
stay online until the last tab closes.

### Connection and access

| Event | Payload | Client should |
| --- | --- | --- |
| `access:revoked` | `{ tenantId }` | Tell the user, reload `/auth/me` |
| `auth:expired` | none | Refresh the access token and reconnect (the server then closes the socket) |

## Reconnection

Events missed while offline are **not replayed**. After every (re)connect the client must:

1. `tenant:join` again (membership is re-verified),
2. refetch `GET /boards/:id/snapshot` and replace its local state.

The web app does exactly this and shows a "Connection lost… / Back online" banner. Socket.IO's own reconnection
(exponential back-off, 0.5 s to 5 s) handles the transport; a handshake refused for an expired token is not retried by
Socket.IO, so the app refreshes the token and calls `connect()` itself.

## Scaling note

Rooms and presence live in the memory of one Node process. To run several API instances, add the Socket.IO Redis
adapter (so room broadcasts cross instances) and move the presence map into Redis. This is not implemented.
