-- 002_row_level_security.sql
-- Defence in depth. The API authorises every request in application code; this
-- migration adds a second, independent barrier inside PostgreSQL.
--
-- All tenant data operations run in a transaction that does
--     SET LOCAL ROLE kanban_app;
--     SELECT set_config('app.tenant_id', '<tenant uuid>', true);
-- and row-level security then hides every row whose tenant_id differs. A query
-- that forgot its WHERE tenant_id = ... clause returns nothing from another tenant.
--
-- If the database user may not create roles (some managed Postgres plans), the
-- role is skipped and the API logs that the RLS layer is inactive. The
-- application-level checks still apply.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kanban_app') THEN
    CREATE ROLE kanban_app NOLOGIN;
  END IF;
  EXECUTE format('GRANT kanban_app TO %I', current_user);
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'kanban_app role not created: RLS layer will be inactive';
END
$$;

ALTER TABLE boards            ENABLE ROW LEVEL SECURITY;
ALTER TABLE columns           ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks             ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_logs     ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys  ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships       ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants           ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON boards
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON columns
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON tasks
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON activity_logs
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON idempotency_keys
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON tenants
  USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Inside a tenant transaction the app role sees only that tenant's memberships
-- plus the organization-level (org admin) rows of the tenant's organization.
CREATE POLICY tenant_isolation ON memberships
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    OR (
      tenant_id IS NULL
      AND organization_id = (
        SELECT organization_id FROM tenants
        WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid
      )
    )
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kanban_app') THEN
    GRANT USAGE ON SCHEMA public TO kanban_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON boards, columns, tasks, idempotency_keys TO kanban_app;
    -- the audit trail is append-only for the application role
    GRANT SELECT, INSERT ON activity_logs TO kanban_app;
    GRANT SELECT ON memberships, tenants TO kanban_app;
    -- never expose password hashes to tenant-scoped queries
    GRANT SELECT (id, name, email) ON users TO kanban_app;
  END IF;
END
$$;
