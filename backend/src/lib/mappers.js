// Row -> API shape. Keeps snake_case out of the HTTP/WebSocket contract.
export const mapUser = (u) => ({ id: u.id, name: u.name, email: u.email });

export const mapTask = (r) => ({
  id: r.id,
  boardId: r.board_id,
  columnId: r.column_id,
  tenantId: r.tenant_id,
  title: r.title,
  description: r.description,
  assignedTo: r.assigned_to,
  assignee: r.assigned_to ? { id: r.assigned_to, name: r.assignee_name ?? null } : null,
  priority: r.priority,
  dueDate: r.due_date,
  labels: r.labels ?? [],
  position: r.position,
  version: r.version,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at ?? null,
});

export const mapColumn = (r) => ({
  id: r.id,
  boardId: r.board_id,
  tenantId: r.tenant_id,
  name: r.name,
  position: r.position,
});

export const mapBoard = (r) => ({
  id: r.id,
  organizationId: r.organization_id,
  tenantId: r.tenant_id,
  name: r.name,
  description: r.description,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  ...(r.task_count !== undefined ? { taskCount: r.task_count } : {}),
});

export const mapActivity = (r) => ({
  id: r.id,
  tenantId: r.tenant_id,
  boardId: r.board_id,
  entityType: r.entity_type,
  entityId: r.entity_id,
  action: r.action,
  details: r.details,
  createdAt: r.created_at,
  user: r.user_id ? { id: r.user_id, name: r.user_name ?? null } : null,
});

export const TASK_SELECT = `
  SELECT t.id, t.board_id, t.column_id, t.tenant_id, t.title, t.description, t.assigned_to,
         t.priority, t.due_date, t.labels, t.position, t.version, t.created_by,
         t.created_at, t.updated_at, t.deleted_at, a.name AS assignee_name
  FROM tasks t
  LEFT JOIN users a ON a.id = t.assigned_to`;
