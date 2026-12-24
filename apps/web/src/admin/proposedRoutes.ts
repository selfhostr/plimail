// The routes of the administration, from the contract, with the few fields it does not have yet (issue #49): each is the
// contract's own route with one shape extended, so that nothing else can drift from the server. When the contract has
// them, take the plain `route()` and delete the extension.
//
// - `disabledAt` on a user, `disabled` in `admin.updateUser`: no server suspends an account yet. The page offers it
//   only when the field is there.
// - `registration_mode` (`closed` has no equivalent today): « Personne » shows only once the server stores a mode.
// - `admin.status`: no server has it. « État du serveur » then shows what `/api/health` says.
import { route } from '@plimail/client';
import { AdminUser, defineRoutes, ErrorBody, type Invite, SettingsPatch } from '@plimail/contract';
import { z } from 'zod';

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

const listUsers = route('admin.listUsers');
export const listUsersRoute = {
  ...listUsers,
  // Ignored by a server that does not search: the page filters what it loaded.
  query: listUsers.query.extend({ q: z.string().optional() }),
  responses: {
    ...listUsers.responses,
    200: listUsers.responses[200].extend({ users: z.array(AdminUserX) }),
  },
};

const updateUser = route('admin.updateUser');
export const updateUserRoute = {
  ...updateUser,
  body: updateUser.body.extend({ disabled: z.boolean().optional() }),
};

const updateSettings = route('admin.updateSettings');
export const updateSettingsRoute = {
  ...updateSettings,
  body: SettingsPatch.extend({ registration_mode: RegistrationMode.optional() }),
};

export const createUserRoute = route('admin.createUser');
export const revokeUserSessionsRoute = route('admin.revokeUserSessions');
export const createInviteRoute = route('admin.createInvite');

export const [statusRoute] = defineRoutes([
  {
    id: 'admin.status',
    method: 'GET',
    path: '/api/admin/status',
    auth: 'session',
    responses: { 200: AdminStatus, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/admin.md#adminstatus',
  },
]);
