// Routes the administration needs and the contract does not have yet, as proposed to Theroxat on issue #49.
// Each sits beside its contract twin in `packages/contract/src/api/admin.ts` (same `ErrorBody`, `OkBody`,
// session auth, admin only). When the contract has them, delete this file and import from `route()`.
//
// - `admin.listUsers`: adds `?q=` and `disabledAt` on each user. Without them the page filters the loaded
//   users itself and shows nobody as disabled.
// - `admin.createUser`, `admin.revokeUserSessions`, `admin.status`: new. A 404 shows « Pas encore disponible ».
// - `admin.updateUser`: adds `disabled`.
// - `admin.createInvite`: adds `expiresInDays` (the server keeps 7 days until then).
// - `admin.updateSettings`: adds `registration_mode` (`closed` has no equivalent today).
import { AdminUser, defineRoutes, ErrorBody, type Invite, OkBody, SettingsPatch } from '@plimail/contract';
import { z } from 'zod';

const IdParams = z.object({ id: z.string() });

export const AdminUserX = AdminUser.extend({ disabledAt: z.string().nullable().optional() });
export type AdminUserX = z.infer<typeof AdminUserX>;
export type InviteRow = z.infer<typeof Invite>;

export const RegistrationMode = z.enum(['open', 'invite', 'closed']);
export type RegistrationMode = z.infer<typeof RegistrationMode>;

export const ServiceState = z.enum(['ok', 'degraded', 'down', 'disabled']);
export type ServiceState = z.infer<typeof ServiceState>;

export const AdminStatus = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  sha: z.string(),
  startedAt: z.string(),
  services: z.array(
    z.object({
      id: z.string(),
      state: ServiceState,
      detail: z.string().nullable(),
    }),
  ),
  migrations: z.object({ applied: z.number(), latest: z.string(), pending: z.number() }),
  disk: z.object({ path: z.string(), totalBytes: z.number(), freeBytes: z.number() }).nullable(),
  accounts: z.array(
    z.object({
      accountId: z.string(),
      userId: z.string(),
      username: z.string(),
      email: z.string(),
      connected: z.boolean(),
      idling: z.boolean(),
      mode: z.enum(['idle', 'poll']).nullable(),
      lastSyncAt: z.string().nullable(),
      lastError: z.string().nullable(),
      problem: z.string().nullable(),
    }),
  ),
});
export type AdminStatus = z.infer<typeof AdminStatus>;

export const adminProposedRoutes = defineRoutes([
  {
    id: 'admin.listUsers',
    method: 'GET',
    path: '/api/admin/users',
    auth: 'session',
    query: z.object({
      limit: z.string().optional(),
      offset: z.string().optional(),
      q: z.string().optional(),
    }),
    responses: {
      200: z.object({ users: z.array(AdminUserX), total: z.number() }),
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: 'specs/api/admin.md#adminlistusers',
  },
  {
    id: 'admin.createUser',
    method: 'POST',
    path: '/api/admin/users',
    auth: 'session',
    body: z.object({ username: z.string(), password: z.string(), isAdmin: z.boolean().optional() }),
    responses: {
      200: z.object({ ok: z.literal(true), user: AdminUserX }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
    },
    spec: 'specs/api/admin.md#admincreateuser',
  },
  {
    id: 'admin.updateUser',
    method: 'PATCH',
    path: '/api/admin/users/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      isAdmin: z.boolean().optional(),
      disabled: z.boolean().optional(),
      aiEnabled: z.boolean().optional(),
      username: z.string().optional(),
      recoveryEmail: z.string().nullable().optional(),
    }),
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
    },
    spec: 'specs/api/admin.md#adminupdateuser',
  },
  {
    id: 'admin.revokeUserSessions',
    method: 'POST',
    path: '/api/admin/users/:id/sessions/revoke',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ ok: z.literal(true), revoked: z.number() }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
    },
    spec: 'specs/api/admin.md#adminrevokeusersessions',
  },
  {
    id: 'admin.createInvite',
    method: 'POST',
    path: '/api/admin/invites',
    auth: 'session',
    body: z.object({ email: z.string(), expiresInDays: z.number().int().min(1).max(30).optional() }),
    responses: {
      200: z.object({
        ok: z.literal(true),
        inviteUrl: z.string(),
        emailSent: z.boolean(),
        emailError: z.string().nullable(),
      }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      500: ErrorBody,
    },
    spec: 'specs/api/admin.md#admincreateinvite',
  },
  {
    id: 'admin.updateSettings',
    method: 'PATCH',
    path: '/api/admin/settings',
    auth: 'session',
    body: SettingsPatch.extend({ registration_mode: RegistrationMode.optional() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: 'specs/api/admin.md#adminupdatesettings',
  },
  {
    id: 'admin.status',
    method: 'GET',
    path: '/api/admin/status',
    auth: 'session',
    responses: { 200: AdminStatus, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/admin.md#adminstatus',
  },
]);

export const [
  listUsersRoute,
  createUserRoute,
  updateUserRoute,
  revokeUserSessionsRoute,
  createInviteRoute,
  updateSettingsRoute,
  statusRoute,
] = adminProposedRoutes;
