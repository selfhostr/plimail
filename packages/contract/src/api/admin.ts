import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody, queryInt, SmtpDisabledBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/admin.md';

const Uuid = z.uuid();
const IdParams = z.object({ id: z.string() });
/** A repeated key (`?limit=1&limit=2`) arrives as an array: the old backend read `parseInt` of its text, so it passes. */
const PagingValue = queryInt(z.union([z.string(), z.array(z.string())])).optional();
const Paging = z.object({ limit: PagingValue, offset: PagingValue });

/** A row of the admin's Users list. `created_at` stays snake case, as the old backend sends it. */
export const AdminUser = z.object({
  id: Uuid,
  username: z.string(),
  created_at: z.string(),
  avatar: z.string().nullable(),
  isAdmin: z.boolean(),
  totpEnabled: z.boolean(),
  lastSeenAt: z.string().nullable(),
  recoveryEmail: z.string().nullable(),
  hasPassword: z.boolean(),
  aiEnabled: z.boolean(),
});

/** An `auth_events` row as stored. `id` is a BIGSERIAL, which node-postgres returns as a string. */
export const AuthEvent = z.object({
  id: z.union([z.string(), z.number()]),
  event_type: z.string(),
  username: z.string().nullable(),
  user_id: Uuid.nullable(),
  actor_username: z.string().nullable(),
  ip: z.string().nullable(),
  success: z.boolean(),
  created_at: z.string(),
});

/** An `invites` row joined with the username of whoever used it. */
export const Invite = z.object({
  id: Uuid,
  email: z.string(),
  token: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  used_at: z.string().nullable(),
  used_by_username: z.string().nullable(),
});

/** Every `system_settings` row, values as stored text. */
export const SystemSettings = z.record(z.string(), z.string());

export const SettingsPatch = z.object({
  registration_open: z.boolean().optional(),
  internal_auth_disabled: z.boolean().optional(),
  api_tokens_enabled: z.boolean().optional(),
  auth_max_attempts: z.union([z.number(), z.string()]).nullable().optional(),
  auth_window_minutes: z.union([z.number(), z.string()]).nullable().optional(),
  allow_private_hosts: z.boolean().optional(),
  allow_insecure_tls: z.boolean().optional(),
  allow_nonstandard_ports: z.boolean().optional(),
  backup_include_mail: z.boolean().optional(),
  mfa_enforcement: z.enum(['off', 'required']).nullable().optional(),
  mfa_device_trust: z.enum(['never', '7d', '30d', 'permanent']).nullable().optional(),
  custom_css: z.string().max(50000).optional(),
});

/** The system email configuration as the admin page sees it: the password is a placeholder. */
export const SystemEmailConfig = z.object({
  host: z.string(),
  port: z.number(),
  tls: z.string(),
  user: z.string(),
  pass: z.string(),
  fromName: z.string(),
  fromEmail: z.string(),
});

export const adminRoutes = defineRoutes([
  {
    id: 'admin.listUsers',
    method: 'GET',
    path: '/api/admin/users',
    auth: 'session',
    query: Paging,
    responses: {
      200: z.object({ users: z.array(AdminUser), total: z.number() }),
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: `${SPEC}#adminlistusers`,
  },
  {
    id: 'admin.updateUser',
    method: 'PATCH',
    path: '/api/admin/users/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      isAdmin: z.boolean().optional(),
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
    spec: `${SPEC}#adminupdateuser`,
  },
  {
    id: 'admin.deleteUser',
    method: 'DELETE',
    path: '/api/admin/users/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#admindeleteuser`,
  },
  {
    id: 'admin.disableUserTotp',
    method: 'POST',
    path: '/api/admin/users/:id/totp/disable',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#admindisableusertotp`,
  },
  {
    id: 'admin.setUserPassword',
    method: 'POST',
    path: '/api/admin/users/:id/password',
    auth: 'session',
    params: IdParams,
    body: z.object({ password: z.string(), pgpKeys: z.array(z.unknown()).optional() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#adminsetuserpassword`,
  },
  {
    // New (asked on #49): an account made by the administrator, whatever the registration mode.
    id: 'admin.createUser',
    method: 'POST',
    path: '/api/admin/users',
    auth: 'session',
    body: z.object({ username: z.string(), password: z.string(), isAdmin: z.boolean().optional() }),
    responses: {
      200: z.object({ ok: z.literal(true), user: AdminUser }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      409: ErrorBody,
    },
    spec: `${SPEC}#admincreateuser`,
  },
  {
    // New (asked on #49): signs a user out everywhere, with the mechanism of a password change.
    id: 'admin.revokeUserSessions',
    method: 'POST',
    path: '/api/admin/users/:id/sessions/revoke',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ ok: z.literal(true), revoked: z.number().int() }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#adminrevokeusersessions`,
  },
  {
    id: 'admin.listUserIdentities',
    method: 'GET',
    path: '/api/admin/users/:id/identities',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ identities: z.array(z.object({ id: Uuid })) }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#adminlistuseridentities`,
  },
  {
    id: 'admin.unlinkUserIdentity',
    method: 'DELETE',
    path: '/api/admin/users/:id/identities/:identityId',
    auth: 'session',
    params: z.object({ id: z.string(), identityId: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#adminunlinkuseridentity`,
  },
  {
    id: 'admin.getSettings',
    method: 'GET',
    path: '/api/admin/settings',
    auth: 'session',
    responses: { 200: z.object({ settings: SystemSettings }), 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#admingetsettings`,
  },
  {
    id: 'admin.updateSettings',
    method: 'PATCH',
    path: '/api/admin/settings',
    auth: 'session',
    body: SettingsPatch,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#adminupdatesettings`,
  },
  {
    id: 'admin.getAuthEvents',
    method: 'GET',
    path: '/api/admin/auth-events',
    auth: 'session',
    query: Paging,
    responses: {
      200: z.object({ events: z.array(AuthEvent), total: z.number() }),
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: `${SPEC}#admingetauthevents`,
  },
  {
    id: 'admin.listInvites',
    method: 'GET',
    path: '/api/admin/invites',
    auth: 'session',
    query: Paging,
    responses: {
      200: z.object({ invites: z.array(Invite), total: z.number() }),
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: `${SPEC}#adminlistinvites`,
  },
  {
    id: 'admin.createInvite',
    method: 'POST',
    path: '/api/admin/invites',
    auth: 'session',
    body: z.object({ email: z.string() }),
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
    spec: `${SPEC}#admincreateinvite`,
  },
  {
    id: 'admin.deleteInvite',
    method: 'DELETE',
    path: '/api/admin/invites/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#admindeleteinvite`,
  },
  {
    id: 'admin.getSystemEmail',
    method: 'GET',
    path: '/api/admin/system-email',
    auth: 'session',
    responses: {
      200: z.object({ config: SystemEmailConfig.nullable() }),
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: `${SPEC}#admingetsystememail`,
  },
  {
    id: 'admin.saveSystemEmail',
    method: 'POST',
    path: '/api/admin/system-email',
    auth: 'session',
    body: z.object({
      host: z.string(),
      port: z.union([z.number(), z.string()]).optional(),
      tls: z.string().optional(),
      user: z.string(),
      pass: z.string().optional(),
      fromName: z.string().optional(),
      fromEmail: z.string().optional(),
    }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#adminsavesystememail`,
  },
  {
    id: 'admin.testSystemEmail',
    method: 'POST',
    path: '/api/admin/system-email/test',
    auth: 'session',
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      500: ErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#admintestsystememail`,
  },
  {
    id: 'admin.deleteSystemEmail',
    method: 'DELETE',
    path: '/api/admin/system-email',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#admindeletesystememail`,
  },
  {
    id: 'admin.listOidcProviders',
    method: 'GET',
    path: '/api/admin/oidc',
    auth: 'session',
    responses: {
      200: z.object({ providers: z.array(z.object({ id: Uuid })) }),
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: `${SPEC}#adminlistoidcproviders`,
  },
  {
    id: 'admin.createOidcProvider',
    method: 'POST',
    path: '/api/admin/oidc',
    auth: 'session',
    responses: { 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#admincreateoidcprovider`,
  },
  {
    id: 'admin.updateOidcProvider',
    method: 'PATCH',
    path: '/api/admin/oidc/:id',
    auth: 'session',
    params: IdParams,
    responses: { 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#adminupdateoidcprovider`,
  },
  {
    id: 'admin.deleteOidcProvider',
    method: 'DELETE',
    path: '/api/admin/oidc/:id',
    auth: 'session',
    params: IdParams,
    responses: { 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#admindeleteoidcprovider`,
  },
  {
    id: 'admin.backupReauth',
    method: 'GET',
    path: '/api/admin/backup/reauth',
    auth: 'session',
    responses: { 401: ErrorBody, 403: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#adminbackupreauth`,
  },
  {
    id: 'admin.backupConfirm',
    method: 'POST',
    path: '/api/admin/backup/confirm',
    auth: 'session',
    responses: { 401: ErrorBody, 403: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#adminbackupconfirm`,
  },
  {
    id: 'admin.backupCheck',
    method: 'GET',
    path: '/api/admin/backup/check',
    auth: 'session',
    query: z.object({ scope: z.string().optional() }),
    responses: { 401: ErrorBody, 403: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#adminbackupcheck`,
  },
  {
    id: 'admin.backupRestore',
    method: 'POST',
    path: '/api/admin/backup/restore',
    auth: 'session',
    responses: { 401: ErrorBody, 403: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#adminbackuprestore`,
  },
]);
