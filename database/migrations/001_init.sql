-- 001_init.sql
-- Core schema: Organization -> Tenant -> Board -> Column -> Task.
--
-- Isolation is enforced by the schema itself, not just by application code:
-- every tenant-owned row carries tenant_id, and composite foreign keys make it
-- impossible for a child row to point at a parent that belongs to another tenant
-- (e.g. a task can never reference a column from another board or tenant).

CREATE TABLE organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  created_at  timestamptz  NOT NULL DEFAULT now(),
  updated_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE TABLE tenants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid         NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name             varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  created_at       timestamptz  NOT NULL DEFAULT now(),
  updated_at       timestamptz  NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name),
  -- target for composite foreign keys that must stay inside one organization
  UNIQUE (id, organization_id)
);
CREATE INDEX tenants_organization_id_idx ON tenants (organization_id);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  email          varchar(254) NOT NULL,
  password_hash  text         NOT NULL,
  -- bumped to invalidate every refresh token the user holds
  token_version  integer      NOT NULL DEFAULT 0,
  created_at     timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

-- A membership ties a user to an organization, and (except for org admins)
-- to one tenant of that organization.
--   org_admin     -> tenant_id IS NULL, access to every tenant of the organization
--   tenant_admin  -> tenant_id set
--   member        -> tenant_id set
CREATE TABLE memberships (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  organization_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  tenant_id        uuid,
  role             varchar(20) NOT NULL CHECK (role IN ('org_admin', 'tenant_admin', 'member')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memberships_scope_ck CHECK (
    (role = 'org_admin' AND tenant_id IS NULL) OR (role <> 'org_admin' AND tenant_id IS NOT NULL)
  ),
  -- the tenant must belong to the same organization as the membership
  CONSTRAINT memberships_tenant_fk FOREIGN KEY (tenant_id, organization_id)
    REFERENCES tenants (id, organization_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX memberships_user_tenant_uq ON memberships (user_id, tenant_id) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX memberships_user_org_admin_uq ON memberships (user_id, organization_id) WHERE tenant_id IS NULL;
CREATE INDEX memberships_user_id_idx ON memberships (user_id);
CREATE INDEX memberships_tenant_id_idx ON memberships (tenant_id);
CREATE INDEX memberships_organization_id_idx ON memberships (organization_id);

CREATE TABLE boards (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid         NOT NULL,
  tenant_id        uuid         NOT NULL,
  name             varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  description      text         NOT NULL DEFAULT '',
  created_by       uuid         REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  updated_at       timestamptz  NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES tenants (id, organization_id) ON DELETE CASCADE,
  UNIQUE (id, tenant_id)
);
CREATE INDEX boards_tenant_id_idx ON boards (tenant_id);

CREATE TABLE columns (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id    uuid         NOT NULL,
  tenant_id   uuid         NOT NULL,
  name        varchar(80)  NOT NULL CHECK (length(btrim(name)) > 0),
  position    integer      NOT NULL,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  FOREIGN KEY (board_id, tenant_id) REFERENCES boards (id, tenant_id) ON DELETE CASCADE,
  UNIQUE (id, board_id)
);
CREATE INDEX columns_board_id_idx ON columns (board_id, position);
CREATE INDEX columns_tenant_id_idx ON columns (tenant_id);

-- Task ordering uses a fractional "position" (double precision). Dropping a card
-- between two neighbours writes ONE row (the midpoint), so concurrent reorders of
-- different cards never touch the same rows. A column is renumbered only when the
-- gap between two neighbours becomes too small to split.
CREATE TABLE tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id     uuid             NOT NULL,
  column_id    uuid             NOT NULL,
  tenant_id    uuid             NOT NULL,
  title        varchar(200)     NOT NULL CHECK (length(btrim(title)) > 0),
  description  text             NOT NULL DEFAULT '',
  assigned_to  uuid             REFERENCES users (id) ON DELETE SET NULL,
  priority     varchar(10)      NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  due_date     date,
  labels       text[]           NOT NULL DEFAULT '{}',
  position     double precision NOT NULL,
  -- optimistic concurrency control: every successful write increments it
  version      integer          NOT NULL DEFAULT 1,
  created_by   uuid             REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz      NOT NULL DEFAULT now(),
  updated_at   timestamptz      NOT NULL DEFAULT now(),
  -- soft delete so "undo delete" and edit-vs-delete races are well defined
  deleted_at   timestamptz,
  -- the column must belong to the same board, and the board to the same tenant
  FOREIGN KEY (column_id, board_id) REFERENCES columns (id, board_id) ON DELETE CASCADE,
  FOREIGN KEY (board_id, tenant_id) REFERENCES boards (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX tasks_tenant_id_idx ON tasks (tenant_id);
CREATE INDEX tasks_board_live_idx ON tasks (tenant_id, board_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_column_order_idx ON tasks (column_id, position) WHERE deleted_at IS NULL;
CREATE INDEX tasks_assigned_to_idx ON tasks (assigned_to) WHERE assigned_to IS NOT NULL;

CREATE TABLE activity_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid         NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id      uuid         REFERENCES users (id) ON DELETE SET NULL,
  -- boards can be deleted while their history is kept, so no foreign key here
  board_id     uuid,
  entity_type  varchar(30)  NOT NULL,
  entity_id    uuid         NOT NULL,
  action       varchar(30)  NOT NULL,
  details      jsonb        NOT NULL DEFAULT '{}'::jsonb,
  -- clock_timestamp(), not now(): entries written in one transaction keep their order
  created_at   timestamptz  NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX activity_logs_tenant_idx ON activity_logs (tenant_id, created_at DESC);
CREATE INDEX activity_logs_board_idx ON activity_logs (tenant_id, board_id, created_at DESC);
CREATE INDEX activity_logs_entity_idx ON activity_logs (entity_type, entity_id, created_at DESC);

-- Lets a client safely retry a create/move after a network failure:
-- the same (user, key) returns the stored response instead of repeating the write.
CREATE TABLE idempotency_keys (
  user_id       uuid         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key           varchar(100) NOT NULL,
  tenant_id     uuid         NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  request_hash  text         NOT NULL,
  status        integer,
  response      jsonb,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
