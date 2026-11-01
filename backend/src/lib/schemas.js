import { z } from 'zod';

const name = (max = 120) => z.string().trim().min(1, 'is required').max(max);
const optionalDate = z.iso.date().nullable();
const labels = z.array(z.string().trim().min(1).max(30)).max(10);

export const idParam = z.object({ id: z.uuid() });
export const tenantIdParam = z.object({ tenantId: z.uuid() });

export const registerBody = z.object({
  name: name(),
  email: z.email().max(254),
  password: z.string().min(8, 'must be at least 8 characters').max(128),
});
export const loginBody = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) });

export const createOrgBody = z.object({ name: name(), firstTenantName: name().optional() });
export const updateOrgBody = z.object({ name: name() });
export const emailBody = z.object({ email: z.email().max(254) });

export const createTenantBody = z.object({ organizationId: z.uuid(), name: name() });
export const listTenantsQuery = z.object({ organizationId: z.uuid().optional() });
export const updateTenantBody = z.object({ name: name() });

export const addTenantMemberBody = z.object({ email: z.email().max(254), role: z.enum(['member', 'tenant_admin']) });
export const updateMembershipBody = z.object({ role: z.enum(['member', 'tenant_admin']) });

export const tenantQuery = z.object({ tenantId: z.uuid() });
export const createBoardBody = z.object({
  tenantId: z.uuid().optional(),
  name: name(),
  description: z.string().max(2000).optional(),
  columns: z.array(name(80)).min(1).max(12).optional(),
});
export const updateBoardBody = z
  .object({ name: name().optional(), description: z.string().max(2000).optional() })
  .refine((v) => v.name !== undefined || v.description !== undefined, 'Nothing to update');

export const createColumnBody = z.object({
  boardId: z.uuid(),
  name: name(80),
  position: z.number().int().min(1).max(50).optional(),
});
export const updateColumnBody = z
  .object({ name: name(80).optional(), position: z.number().int().min(1).max(50).optional() })
  .refine((v) => v.name !== undefined || v.position !== undefined, 'Nothing to update');

export const createTaskBody = z.object({
  boardId: z.uuid(),
  columnId: z.uuid(),
  title: name(200),
  description: z.string().max(10000).optional(),
  assignedTo: z.uuid().nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  dueDate: optionalDate.optional(),
  labels: labels.optional(),
});

export const updateTaskBody = z
  .object({
    expectedVersion: z.number().int().min(1),
    title: name(200).optional(),
    description: z.string().max(10000).optional(),
    assignedTo: z.uuid().nullable().optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    dueDate: optionalDate.optional(),
    labels: labels.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'expectedVersion'), 'Nothing to update');

export const moveTaskBody = z.object({
  columnId: z.uuid(),
  // The neighbours the card was dropped between (as the client saw them). Intent-preserving
  // even if other people reorder the column meanwhile; omit both to append at the bottom.
  afterId: z.uuid().nullable().optional(),
  beforeId: z.uuid().nullable().optional(),
  expectedVersion: z.number().int().min(1),
});

export const listTasksQuery = z.object({
  tenantId: z.uuid().optional(),
  boardId: z.uuid().optional(),
  columnId: z.uuid().optional(),
  assignedTo: z.uuid().optional(),
});

export const activityQuery = z.object({
  boardId: z.uuid().optional(),
  before: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
