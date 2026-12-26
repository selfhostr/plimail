import { z } from 'zod';
import {
  AvatarColor,
  BinaryBody,
  CodedErrorBody,
  ErrorBody,
  OkBody,
  queryInt,
  SmtpDisabledBody,
} from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/admin.md';

/** `code`: `reauth_required` (confirm it is you, `admin.backupConfirm`), or `browser_only` (an app or a token). */
const Forbidden = ErrorBody.extend({ code: z.string().optional() });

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
  /** The colour of the user's avatar (auth.md#avatar-colour). */
  avatarColor: AvatarColor,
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
  /** What an administrator's action was about: an account's address and server, what changed. Never a secret. */
  detail: z.string().nullable().optional(),
});

/** `signin`: everything that is not an administrator's action (`admin_…`). */
export const AuthEventKind = z.enum(['all', 'signin', 'admin', 'failed']);
export type AuthEventKind = z.infer<typeof AuthEventKind>;

/** What the log and its file are narrowed to. `from` is included, `to` is not. */
export const AuthEventFilter = z.object({
  kind: AuthEventKind.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type AuthEventFilter = z.infer<typeof AuthEventFilter>;

/** Most events in one file, the most recent ones. */
export const AUTH_EVENTS_EXPORT_MAX = 50_000;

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

// ── Backup and restore (specs/api/admin.md#backup-format) ─────────────────

/**
 * The archive format a server writes; a reader refuses a newer one. 3: format 2 with the team chat beside the archive, in
 * encrypted parts. 2: `BackupEnvelope` around the whole archive of format 1, encrypted. A file of format 1 (`BackupManifest`, only its secrets encrypted) still restores.
 */
export const BACKUP_FORMAT = 3;
/** The format of the archive inside, the one that holds the records. */
export const BACKUP_CONTENT_FORMAT = 1;
/** The shortest passphrase an encrypted backup accepts. */
export const BACKUP_PASSPHRASE_MIN = 12;
export const BACKUP_PASSPHRASE_MAX = 1024;

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Count = z.number().int().min(0);

/** What the admin confirms their identity with before a backup or a restore. */
export const BackupReauthKind = z.enum(['password', 'totp', 'totpSetup', 'oidc']);

export const BackupReauthState = z.object({
  reauth: BackupReauthKind,
  /** `reauth` was set less than an hour ago and confirms nothing until then; absent otherwise. */
  newUntil: z.string().optional(),
  /** Until when the last confirmation of this session counts (5 minutes), or null. */
  confirmedUntil: z.string().nullable(),
});

export const BackupConfirmBody = z.object({
  password: z.string().max(1024).optional(),
  totpCode: z.union([z.string().max(32), z.number()]).optional(),
});

export const BackupReauthRefusal = ErrorBody.extend({
  reauth: BackupReauthKind.optional(),
  /** `means_too_new`: the password or the authenticator was set less than an hour ago. */
  code: z.string().optional(),
});

/** What a backup made now would meet: `chatFiles`, the files of the team chat, `maxBytes`, the largest file this server restores. */
export const BackupChecked = z.object({
  ok: z.literal(true),
  chatFiles: z.object({ count: Count, bytes: Count }).optional(),
  /** The ones of a backup without secrets: not those of the private conversations. */
  channelFiles: z.object({ count: Count, bytes: Count }).optional(),
  maxBytes: Count.optional(),
});

export const BackupPrepareBody = z.object({
  /** Default true. False: no password, key or token leaves the server (see the spec for what is lost). */
  includeSecrets: z.boolean().optional(),
  /** Default true. False: the messages of the team chat only name their files. */
  includeChatFiles: z.boolean().optional(),
  /** Always required (it encrypts and signs the file); never stored. */
  passphrase: z.string().max(BACKUP_PASSPHRASE_MAX).optional(),
});

/** A backup over what this server takes at a restore, in bytes. */
export const BackupOverLimit = z.object({
  /** What is over: the file, or its content once unpacked. */
  what: z.enum(['file', 'content']),
  size: Count,
  max: Count,
  /** The smallest `BACKUP_MAX_BYTES` that takes it. */
  setting: Count,
});

export const BackupWarning = z.object({
  code: z.string(),
  message: z.string(),
  /** The people or addresses the message is about, all of them. */
  items: z.array(z.string()).optional(),
  /** With `over_restore_limit`. */
  over: BackupOverLimit.optional(),
});

export const BackupRestoreRefusal = CodedErrorBody.extend({
  /** With `too_large`, when a higher `BACKUP_MAX_BYTES` would take the file. */
  over: BackupOverLimit.optional(),
  /** With `nobody_back`: the administrators of the backup. */
  items: z.array(z.string()).optional(),
  /** With 413: the largest file accepted. */
  maxBytes: Count.optional(),
});

/** One-time download of the archive `prepare` built: `GET /api/admin/backup?token=` within 10 minutes. */
export const BackupPrepared = z.object({
  token: z.string(),
  expiresAt: z.string(),
  filename: z.string(),
  backupId: z.uuid(),
  size: Count,
  includesSecrets: z.boolean(),
  counts: z.record(z.string(), Count),
  warnings: z.array(BackupWarning),
});

export const BackupRestoreQuery = z.object({
  mode: z.string().optional(),
  dryRun: z.string().optional(),
  planHash: z.string().optional(),
  confirm: z.string().optional(),
});

/** The dry run's answer: what the restore would do. Nothing is written. */
export const BackupRestorePlan = z.object({
  dryRun: z.literal(true),
  mode: z.literal('replace'),
  backupId: z.uuid(),
  createdAt: z.string(),
  app: z.object({ name: z.string(), version: z.string() }),
  includesSecrets: z.boolean(),
  /** Rows the restore writes, by record kind. */
  counts: z.record(z.string(), Count),
  /** Rows the replace removes today, by table. */
  existing: z.record(z.string(), Count),
  /** Other users than the admin exist: the execution needs `confirm=wipe`. */
  needsWipeConfirm: z.boolean(),
  /** This backup was restored here and nothing changed since: the execution writes nothing. */
  alreadyRestored: z.boolean(),
  /** The admin's sign-in survives the restore (same username, admin in the backup). */
  staysSignedIn: z.boolean(),
  warnings: z.array(BackupWarning),
  planHash: Sha256,
});

/** A progress line of the execution's `application/x-ndjson` answer. */
export const BackupRestoreProgress = z.object({ kind: z.string(), rows: Count });

/** The last line of the execution's answer, after the commit. An `{ error }` line instead means nothing changed. */
export const BackupRestoreResult = z.object({
  ok: z.literal(true),
  mode: z.literal('replace'),
  backupId: z.uuid(),
  rows: Count,
  counts: z.record(z.string(), Count),
  alreadyRestored: z.boolean(),
  /** The admin was signed out (not an admin of the same name in the backup). */
  signedOut: z.boolean(),
});

const SealedValue = z.object({ iv: z.string(), ct: z.string(), tag: z.string() });

const BackupKdf = z.object({
  alg: z.literal('scrypt'),
  salt: z.string(),
  N: z.number().int(),
  r: z.number().int(),
  p: z.number().int(),
});

/** `manifest.json` of a backup of format 2 or 3: what it takes to open the encrypted archive beside it, nothing else. */
export const BackupEnvelope = z.object({
  kind: z.literal('plimail-backup'),
  format: z.union([z.literal(2), z.literal(BACKUP_FORMAT)]),
  backupId: z.uuid(),
  encryption: z.object({
    kdf: BackupKdf,
    aead: z.literal('aes-256-gcm'),
    /** The entry that holds the archive: nonce (12 bytes), tag (16), ciphertext. */
    file: z.string(),
    /** A fixed text sealed with the key: tells a wrong passphrase from a damaged file. */
    check: SealedValue,
  }),
});

/** `manifest.json`, the first entry of the archive that holds the records (format 1). */
export const BackupManifest = z.object({
  kind: z.literal('plimail-backup'),
  format: z.literal(BACKUP_CONTENT_FORMAT),
  backupId: z.uuid(),
  createdAt: z.string(),
  app: z.object({ name: z.string(), version: z.string() }),
  scope: z.literal('setup'),
  entities: z.record(z.string(), z.object({ file: z.string(), count: Count, sha256: Sha256 })),
  files: z.array(z.object({ path: z.string(), size: Count, sha256: Sha256 })),
  /** False: the secret fields were left out on export (see the spec); the block below still signs the file. */
  includesSecrets: z.boolean(),
  /**
   * Format 3: the team chat is beside this archive, with the bytes of its files or not, with its private conversations
   * (a backup with secrets) or without. Always said; a file of a test version that does not say it held them.
   */
  chat: z.object({ files: z.boolean(), private: z.boolean().optional() }).optional(),
  /** Always present: the passphrase authenticates every backup, with or without secrets. */
  secrets: z.object({
    kdf: BackupKdf,
    aead: z.literal('aes-256-gcm'),
    file: z.string(),
    count: Count,
    sha256: Sha256,
    /** A fixed text sealed with the key: tells a wrong passphrase from a damaged file. */
    check: SealedValue,
    /** HMAC-SHA256 of this manifest with `mac` empty, under a key derived from the passphrase. */
    mac: z.string(),
  }),
  /** Tables left out on purpose (sessions, caches, tokens...). */
  excluded: z.array(z.string()),
});

/** One line of a `data/<entity>.jsonl` file. */
export const BackupRecord = z.object({
  kind: z.string(),
  v: z.number().int().min(1),
  data: z.record(z.string(), z.unknown()),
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
      403: Forbidden,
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
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: Forbidden, 404: ErrorBody },
    spec: `${SPEC}#admindeleteuser`,
  },
  {
    id: 'admin.disableUserTotp',
    method: 'POST',
    path: '/api/admin/users/:id/totp/disable',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: Forbidden, 404: ErrorBody },
    spec: `${SPEC}#admindisableusertotp`,
  },
  {
    id: 'admin.setUserPassword',
    method: 'POST',
    path: '/api/admin/users/:id/password',
    auth: 'session',
    params: IdParams,
    body: z.object({ password: z.string(), pgpKeys: z.array(z.unknown()).optional() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: Forbidden, 404: ErrorBody },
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
      403: Forbidden,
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
      403: Forbidden,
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
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: Forbidden },
    spec: `${SPEC}#adminupdatesettings`,
  },
  {
    id: 'admin.getAuthEvents',
    method: 'GET',
    path: '/api/admin/auth-events',
    auth: 'session',
    query: Paging.extend(AuthEventFilter.shape),
    responses: {
      200: z.object({ events: z.array(AuthEvent), total: z.number() }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
    },
    spec: `${SPEC}#admingetauthevents`,
  },
  {
    id: 'admin.exportAuthEvents',
    method: 'GET',
    path: '/api/admin/auth-events/export',
    auth: 'session',
    query: AuthEventFilter.extend({
      format: z.enum(['csv', 'json']).optional(),
      /** Of the CSV: what the spreadsheet of the reader splits on (a semicolon in French, German and Italian). */
      separator: z.enum(['comma', 'semicolon']).optional(),
    }),
    responses: {
      /** The file, streamed (`Content-Disposition: attachment`): the CSV, or the rows as JSON. */
      200: z.union([BinaryBody, z.array(AuthEvent)]),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#adminexportauthevents`,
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
    body: z.object({
      email: z.string(),
      /** 1, 3, 7 or 30; 7 when absent or anything else. */
      expiresInDays: z.number().optional(),
    }),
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
      200: z.object({
        config: SystemEmailConfig.nullable(),
        /** The last try with it that failed since the server started (`at`, and the SMTP error as it came); null otherwise. */
        lastFailure: z.object({ at: z.string(), message: z.string() }).nullable().optional(),
      }),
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
    responses: {
      200: OkBody,
      400: ErrorBody.extend({ code: z.string().optional() }),
      401: ErrorBody,
      403: Forbidden,
    },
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
    responses: { 200: OkBody, 401: ErrorBody, 403: Forbidden },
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
    responses: { 200: BackupReauthState, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#adminbackupreauth`,
  },
  {
    id: 'admin.backupConfirm',
    method: 'POST',
    path: '/api/admin/backup/confirm',
    auth: 'session',
    body: BackupConfirmBody,
    responses: {
      200: z.object({ confirmedUntil: z.string() }),
      400: BackupReauthRefusal,
      401: ErrorBody,
      403: ErrorBody,
      429: BackupReauthRefusal,
    },
    spec: `${SPEC}#adminbackupconfirm`,
  },
  {
    id: 'admin.backupCheck',
    method: 'GET',
    path: '/api/admin/backup/check',
    auth: 'session',
    query: z.object({ scope: z.string().optional() }),
    responses: {
      200: BackupChecked,
      401: ErrorBody,
      403: ErrorBody,
      409: CodedErrorBody,
      500: CodedErrorBody,
    },
    spec: `${SPEC}#adminbackupcheck`,
  },
  {
    id: 'admin.backupPrepare',
    method: 'POST',
    path: '/api/admin/backup/prepare',
    auth: 'session',
    body: BackupPrepareBody,
    responses: {
      200: BackupPrepared,
      400: CodedErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      409: CodedErrorBody,
      500: CodedErrorBody,
    },
    spec: `${SPEC}#adminbackupprepare`,
  },
  {
    id: 'admin.backupDownload',
    method: 'GET',
    path: '/api/admin/backup',
    auth: 'session',
    query: z.object({ token: z.string().optional(), scope: z.string().optional() }),
    responses: { 200: BinaryBody, 401: ErrorBody, 403: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#adminbackupdownload`,
  },
  {
    id: 'admin.backupRestore',
    method: 'POST',
    path: '/api/admin/backup/restore',
    auth: 'session',
    query: BackupRestoreQuery,
    body: BinaryBody,
    responses: {
      200: z.union([BackupRestorePlan, BackupRestoreResult]),
      400: BackupRestoreRefusal,
      401: ErrorBody,
      403: ErrorBody,
      408: CodedErrorBody,
      409: CodedErrorBody,
      413: BackupRestoreRefusal,
      415: CodedErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#adminbackuprestore`,
  },
  {
    id: 'admin.verifyAllAddresses',
    method: 'POST',
    path: '/api/admin/accounts/verify-addresses',
    auth: 'session',
    responses: {
      200: z.object({ started: z.literal(true), accounts: z.number().int() }),
      401: ErrorBody,
      403: ErrorBody,
      409: CodedErrorBody,
      503: CodedErrorBody,
    },
    spec: `${SPEC}#adminverifyalladdresses`,
  },
]);
