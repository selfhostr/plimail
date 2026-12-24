import { z } from 'zod';
import { ErrorBody, NotificationPlaces, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { AccountErrorCode } from '../ws.ts';

const SPEC = 'specs/api/accounts.md';

/** Any 8-4-4-4-12 hex id, as the old backend's UUID_RE: zod's `uuid` also demands a version and variant. */
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** An error body that can also carry a machine-readable `code`. */
export const AccountErrorBody = ErrorBody.extend({ code: z.string().optional() });

// `AccountErrorCode` (the sync error codes the front maps to copy and actions) lives in `../ws.ts`.

export const SignatureMovedError = ErrorBody.extend({ code: z.literal('signature_moved') });
/**
 * Any change of a host, port, encryption, certificate check or username needs the password typed again; `password` says
 * which one is missing. Optional for older servers.
 */
export const PasswordRequiredForHostError = ErrorBody.extend({
  code: z.literal('password_required_for_host'),
  password: z.enum(['imap', 'smtp']).optional(),
});

/**
 * A port as the frontend sends it: the account form keeps `<input>` values as strings (`"1143"`), the
 * old backend took `Number(port)`. A number or a decimal string is accepted and read as a number; `""`,
 * `"abc"` and floats are refused. The 1 to 65535 range and the 143/993 and 465/587 policy are checked by the
 * route, which keeps the old `IMAP: Port <p> is not a valid port number` message.
 */
export const PortInput = z.union([
  z.number().int(),
  z
    .string()
    .regex(/^\d{1,9}$/)
    .transform(Number),
]);

export const AccountIdParams = z.object({ id: uuid });
export const AccountAliasParams = z.object({ id: uuid, aliasId: uuid });

/** An alias row as listed, created and updated. */
export const AccountAlias = z.object({
  id: uuid,
  account_id: uuid,
  name: z.string(),
  email: z.string(),
  reply_to: z.string().nullable(),
  signature: z.string().nullable(),
  signature_id: uuid.nullable(),
  created_at: z.string(),
});

/**
 * Why the last sync of an account failed, as a fixed code with a fixed English message
 * (`SYNC_ERROR_MESSAGES`): never the server's text, so it carries no address, login or password.
 */
export const SyncErrorReason = z.enum([
  'auth_refused',
  'oauth_sign_in',
  'oauth_app',
  'imap_disabled',
  'unreachable',
  'connection_lost',
  'timeout',
  'tls',
  'server_busy',
  'unknown',
]);
export type SyncErrorReason = z.infer<typeof SyncErrorReason>;

export const SYNC_ERROR_MESSAGES: Record<SyncErrorReason, string> = {
  auth_refused: 'The server refused the login: check the user name and password.',
  oauth_sign_in: 'The sign-in with the provider no longer works: sign in again.',
  oauth_app: 'The provider refused the app itself: an administrator must fix its configuration.',
  imap_disabled: 'The provider accepted the sign-in but IMAP access is turned off for this mailbox.',
  unreachable: 'The server could not be reached: unknown host, connection refused or network unreachable.',
  connection_lost: 'The connection to the server was closed or reset.',
  timeout: 'The server did not answer in time.',
  tls: 'The secure connection failed: TLS certificate or protocol error.',
  server_busy: 'The server refused the connection for now: too many connections or a rate limit.',
  unknown: 'The sync failed for another reason.',
};

/**
 * The engine's live view of the account's sync, kept in memory (empty again after a restart until the engine
 * has tried). `last_success_at`: the last successful sync (the stored `last_sync` until the engine has one).
 * `last_error_reason` and `last_error_message` are null or set together (`last_error_at` is null when the
 * engine does not know when); they clear at the next successful sync.
 */
export const AccountSyncStatus = z.object({
  last_success_at: z.string().nullable(),
  last_error_at: z.string().nullable(),
  last_error_reason: SyncErrorReason.nullable(),
  last_error_message: z.string().nullable(),
});
export type AccountSyncStatus = z.infer<typeof AccountSyncStatus>;

/** What the API returns of an account: never a password nor an OAuth token. */
export const Account = z.object({
  id: uuid,
  name: z.string(),
  sender_name: z.string().nullable(),
  email_address: z.string(),
  color: z.string(),
  icon: z.string().nullable(),
  protocol: z.string(),
  imap_host: z.string().nullable(),
  imap_port: z.number().int().nullable(),
  imap_tls: z.boolean().nullable(),
  imap_skip_tls_verify: z.boolean(),
  smtp_host: z.string().nullable(),
  smtp_port: z.number().int().nullable(),
  smtp_tls: z.string().nullable(),
  auth_user: z.string().nullable(),
  smtp_auth_user: z.string().nullable(),
  oauth_provider: z.enum(['microsoft', 'google']).nullable(),
  oauth_public_client: z.boolean(),
  enabled: z.boolean().nullable(),
  include_in_unified_inbox: z.boolean(),
  notifications_muted: z.boolean(),
  /** Where its new mail notifies; `none` when `notifications_muted`. Always sent since v2.8. */
  notifications: NotificationPlaces.optional(),
  /** IMAP paths whose new mail sends a Web Push; `["INBOX"]` unless set. camelCase on purpose: the web reads this name. */
  notificationFolders: z.array(z.string()).default(['INBOX']),
  last_sync: z.string().nullable(),
  sync_error: z.string().nullable(),
  /** Null when there is no error. An unknown code reads as `connection` in the front. */
  sync_error_code: z.string().nullable(),
  sort_order: z.number().int().nullable(),
  folder_mappings: z.record(z.string(), z.unknown()),
  signature: z.string().nullable(),
  signature_id: uuid.nullable(),
  signature_enabled: z.boolean(),
  created_at: z.string().nullable(),
  categorization_enabled: z.boolean(),
  auto_cc_addresses: z.array(z.string()),
  auto_bcc_addresses: z.array(z.string()),
  /**
   * True once the user proved, with a code sent to `email_address`, that they receive mail there
   * (`accounts.sendVerification`, `accounts.confirmVerification`). Absent from the old backend.
   */
  verified: z.boolean().optional(),
  /**
   * An address not verified yet: `checking` while the server reads its own code back from the mailbox (nothing to
   * do), `code` when a code was sent that it has not found (`accounts.confirmVerification` takes it). Null or absent:
   * neither. Each change is announced by `accounts_changed` on `/ws`.
   */
  verification: z.enum(['checking', 'code']).nullable().optional(),
  /** Live sync state, see `AccountSyncStatus`: on `GET /api/accounts` and the single-account answers. */
  sync_status: AccountSyncStatus.optional(),
});

export const NotificationFoldersBody = z.object({
  folders: z.array(z.string().min(1).max(512)).max(500),
});

export const AccountWithAliases = Account.extend({ aliases: z.array(AccountAlias) });

/** How the account reaches its mailbox. `imap` (the default) or `jmap` (RFC 8620, 8621: read-only for now). */
export const AccountProtocol = z.enum(['imap', 'jmap']);

/**
 * JMAP fields of `accounts.create` and `accounts.test`. `jmap_session_url`: the session URL, or a host or
 * origin to discover it from (`/.well-known/jmap`); left out, the address's domain is looked up (SRV
 * `_jmap._tcp`, then `https://<domain>/.well-known/jmap`). `jmap_token`: an API token sent as Bearer, instead
 * of `auth_user` (default: the address) and `auth_pass`.
 */
const JmapFields = {
  jmap_session_url: z.string().max(2048).optional(),
  jmap_token: z.string().min(1).max(4096).optional(),
};

export const CreateAccountBody = z.object({
  name: z.string().min(1),
  email_address: z.string().min(1),
  sender_name: z.string().nullish(),
  color: z.string().optional(),
  icon: z.string().nullish(),
  protocol: AccountProtocol.optional(),
  ...JmapFields,
  imap_host: z.string().optional(),
  imap_port: PortInput.optional(),
  imap_skip_tls_verify: z.boolean().optional(),
  smtp_host: z.string().optional(),
  smtp_port: PortInput.optional(),
  smtp_tls: z.string().optional(),
  auth_user: z.string().optional(),
  auth_pass: z.string().optional(),
  smtp_auth_user: z.string().nullish(),
  smtp_auth_pass: z.string().nullish(),
  signature: z.string().nullish(),
  signature_enabled: z.boolean().optional(),
});

/** Partial: only the keys present are written. Other keys are ignored. */
export const UpdateAccountBody = z
  .object({
    name: z.string(),
    sender_name: z.string().nullable(),
    color: z.string(),
    icon: z.string().nullable(),
    enabled: z.boolean(),
    include_in_unified_inbox: z.boolean(),
    /** Muted for every device, or not. `notifications`, when present, decides instead. */
    notifications_muted: z.boolean(),
    /** Where its new mail notifies: `none` mutes the account, anything else unmutes it. */
    notifications: NotificationPlaces,
    auth_user: z.string().nullable(),
    /** Write-only. Required again when `imap_host` changes. */
    auth_pass: z.string(),
    sort_order: z.number().int(),
    imap_host: z.string().nullable(),
    imap_port: PortInput,
    imap_tls: z.boolean(),
    imap_skip_tls_verify: z.boolean(),
    smtp_host: z.string().nullable(),
    smtp_port: PortInput,
    smtp_tls: z.string(),
    smtp_auth_user: z.string().nullable(),
    /** Write-only. Required again when `smtp_host` changes and the account has its own SMTP password. */
    smtp_auth_pass: z.string().nullable(),
    folder_mappings: z.record(z.string(), z.unknown()),
    signature_enabled: z.boolean(),
    categorization_enabled: z.boolean(),
    /** At most 10 bare addresses, no overlap with the Bcc list. */
    auto_cc_addresses: z.array(z.string()).nullable(),
    auto_bcc_addresses: z.array(z.string()).nullable(),
    /** Ignored when unchanged, refused with 409 `signature_moved` when changed. */
    signature: z.string().nullable(),
  })
  .partial();

export const ReorderBody = z.object({ ids: z.array(uuid).min(1).max(500) });

export const AutodiscoverBody = z.object({ email: z.string().min(1).max(254) });

export const DiscoveredServer = z.object({
  host: z.string(),
  port: z.number().int(),
  tls: z.enum(['SSL', 'STARTTLS']),
});

/**
 * What to show after the address: `redirect` the provider's own page (`oauth.googleStart`, `oauth.microsoftStart`),
 * `code` a code to type at Microsoft (`oauth.deviceStart`), `password` the usual form, `unavailable` nothing this
 * server can sign in: Microsoft takes no password and no Microsoft app is set up here for this kind of account.
 */
export const AutodiscoverSignIn = z.enum(['redirect', 'code', 'password', 'unavailable']);
export type AutodiscoverSignIn = z.infer<typeof AutodiscoverSignIn>;

export const AutodiscoverResult = z.object({
  source: z.enum(['ispdb', 'autoconfig', 'wellknown', 'srv', 'mx', 'mx-ispdb', 'guess']),
  domain: z.string(),
  imap: DiscoveredServer,
  smtp: DiscoveredServer.nullable(),
  username: z.string(),
  smtpUsername: z.string().nullable(),
  oauth: z.enum(['google', 'microsoft']).nullable(),
  /** Who hosts the mailbox: `google` and `microsoft` have a provider sign-in, `imap` takes a password. Same as `oauth`, with `imap` for null. */
  provider: z.enum(['google', 'microsoft', 'imap']),
  /** The same as `signIn` being `redirect`. */
  oauthAvailable: z.boolean(),
  signIn: AutodiscoverSignIn,
  /** A Microsoft account: `personal` (Outlook.com, Hotmail, Live, MSN) or `work` (Microsoft 365); null for any other. */
  microsoftAccount: z.enum(['personal', 'work']).nullable(),
  caldavUrl: z.string().nullable(),
});

export const AliasBody = z.object({
  name: z.string().min(1),
  email: z.string().min(1),
  reply_to: z.string().nullish(),
  /** Create only: adopted into the signature library. On update: 409 `signature_moved` if changed. */
  signature: z.string().nullish(),
});

export const ReconnectQuery = z.object({ wait: z.string().optional() });

/**
 * `delete?serverFilters=off`: also stops the filters and the out-of-office reply Plimail put on the mail server, which
 * otherwise go on running there without the account.
 */
export const RemoveAccountQuery = z.object({ serverFilters: z.literal('off').optional() });

/**
 * `serverFilters`, only when asked: `off` they are stopped, `none` there were none running, `failed` they may still
 * run, `unknown` the server cannot be asked and nothing says there were any. The account is removed in every case.
 */
export const AccountRemoved = z.object({
  ok: z.literal(true),
  serverFilters: z.enum(['off', 'none', 'failed', 'unknown']).optional(),
});
export type AccountRemoved = z.infer<typeof AccountRemoved>;

/** Answer of `reconnect` without `wait`. */
export const ReconnectAccepted = OkBody;

/** Answer of `reconnect?wait=1`. `code` falls back to `connection`. */
export const ReconnectReport = z.discriminatedUnion('connection', [
  z.object({ ok: z.literal(true), connection: z.literal('connected') }).meta({ id: 'ReconnectConnected' }),
  z.object({ ok: z.literal(true), connection: z.literal('connecting') }).meta({ id: 'ReconnectConnecting' }),
  z
    .object({ ok: z.literal(true), connection: z.literal('failed'), code: z.string(), error: z.string() })
    .meta({ id: 'ReconnectFailed' }),
]);

export const ReindexResult = z.object({ ok: z.literal(true), alreadyRunning: z.boolean() });

/**
 * `POST /api/accounts/test`: the connection fields of `accounts.create`, all optional, plus `accountId`
 * to test an edit of a saved account (a field left out, the passwords included, is then the saved one).
 */
export const TestAccountBody = z.object({
  accountId: uuid.optional(),
  /** Of a new account; a saved account is tested with its own protocol. */
  protocol: AccountProtocol.optional(),
  ...JmapFields,
  email_address: z.string().max(320).optional(),
  imap_host: z.string().max(253).optional(),
  imap_port: PortInput.optional(),
  imap_skip_tls_verify: z.boolean().optional(),
  smtp_host: z.string().max(253).nullish(),
  smtp_port: PortInput.optional(),
  smtp_tls: z.string().optional(),
  auth_user: z.string().max(320).optional(),
  auth_pass: z.string().max(1000).optional(),
  smtp_auth_user: z.string().max(320).nullish(),
  smtp_auth_pass: z.string().max(1000).nullish(),
});

/** What one server answered: logged in, or why not (`code` as `sync_error_code`). */
export const ConnectionProbe = z.union([
  z.object({ ok: z.literal(true) }).meta({ id: 'ConnectionProbeOk' }),
  z
    .object({ ok: z.literal(false), code: AccountErrorCode, error: z.string() })
    .meta({ id: 'ConnectionProbeFailed' }),
]);

/** `smtp` is null when no SMTP server was given. */
export const ImapTestResult = z
  .object({
    ok: z.literal(true),
    imap: ConnectionProbe,
    smtp: ConnectionProbe.nullable(),
  })
  .meta({ id: 'ImapTestResult' });

/** A JMAP account: the session it found (`session_url`, null when none answered) and whether it signed in. */
export const JmapTestResult = z
  .object({
    ok: z.literal(true),
    protocol: z.literal('jmap'),
    jmap: ConnectionProbe,
    session_url: z.string().nullable(),
  })
  .meta({ id: 'JmapTestResult' });

export const TestAccountResult = z.union([ImapTestResult, JmapTestResult]);

/** `accounts.sendVerification`: a code is on its way to the account's address. */
export const VerificationSent = z.object({ sent: z.literal(true), expires_at: z.string() });

/** `accounts.confirmVerification`: the code the user received, as typed (spaces ignored). */
export const ConfirmVerificationBody = z.object({ code: z.string().min(1).max(32) });

export const VerificationConfirmed = z.object({ verified: z.literal(true) });

/** A wrong code: how many more tries the pending code allows. */
export const VerificationCodeError = AccountErrorBody.extend({ attempts_left: z.number().int().optional() });

/** Most folders one `accounts.setSyncedFolders` takes. */
export const SYNCED_FOLDERS_MAX = 2000;

/**
 * The folders of the account to sync, by IMAP path (`MailFolder.path`). Each must be a folder of the
 * account; INBOX is synced whether it is listed or not. A list the route refuses answers 400.
 */
export const SyncedFoldersBody = z.object({
  paths: z.array(z.string().min(1).max(500)).min(1).max(SYNCED_FOLDERS_MAX),
});

export const accountsRoutes = defineRoutes([
  {
    id: 'accounts.list',
    method: 'GET',
    path: '/api/accounts',
    auth: 'session',
    responses: { 200: z.array(AccountWithAliases), 401: ErrorBody },
    spec: `${SPEC}#accountslist`,
  },
  {
    id: 'accounts.create',
    method: 'POST',
    path: '/api/accounts',
    auth: 'session',
    body: CreateAccountBody,
    responses: { 200: Account, 400: ErrorBody, 401: ErrorBody, 429: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#accountscreate`,
  },
  {
    id: 'accounts.reorder',
    method: 'PATCH',
    path: '/api/accounts/order',
    auth: 'session',
    body: ReorderBody,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 409: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#accountsreorder`,
  },
  {
    id: 'accounts.autodiscover',
    method: 'POST',
    path: '/api/accounts/autodiscover',
    auth: 'session',
    body: AutodiscoverBody,
    responses: { 200: AutodiscoverResult, 400: ErrorBody, 401: ErrorBody, 429: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#accountsautodiscover`,
  },
  {
    id: 'accounts.update',
    method: 'PUT',
    path: '/api/accounts/:id',
    auth: 'session',
    params: AccountIdParams,
    body: UpdateAccountBody,
    responses: {
      200: Account,
      400: z.union([PasswordRequiredForHostError, AccountErrorBody]),
      401: ErrorBody,
      404: ErrorBody,
      409: SignatureMovedError,
      429: ErrorBody,
    },
    spec: `${SPEC}#accountsupdate`,
  },
  {
    id: 'accounts.delete',
    method: 'DELETE',
    path: '/api/accounts/:id',
    auth: 'session',
    params: AccountIdParams,
    query: RemoveAccountQuery,
    responses: { 200: AccountRemoved, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#accountsdelete`,
  },
  {
    id: 'accounts.reconnect',
    method: 'POST',
    path: '/api/accounts/:id/reconnect',
    auth: 'session',
    params: AccountIdParams,
    query: ReconnectQuery,
    responses: {
      200: z.union([ReconnectReport, ReconnectAccepted]),
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#accountsreconnect`,
  },
  {
    id: 'accounts.listAliases',
    method: 'GET',
    path: '/api/accounts/:id/aliases',
    auth: 'session',
    params: AccountIdParams,
    responses: { 200: z.array(AccountAlias), 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#accountslistaliases`,
  },
  {
    id: 'accounts.createAlias',
    method: 'POST',
    path: '/api/accounts/:id/aliases',
    auth: 'session',
    params: AccountIdParams,
    body: AliasBody,
    responses: { 200: AccountAlias, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#accountscreatealias`,
  },
  {
    id: 'accounts.updateAlias',
    method: 'PUT',
    path: '/api/accounts/:id/aliases/:aliasId',
    auth: 'session',
    params: AccountAliasParams,
    body: AliasBody,
    responses: {
      200: AccountAlias,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      409: SignatureMovedError,
    },
    spec: `${SPEC}#accountsupdatealias`,
  },
  {
    id: 'accounts.deleteAlias',
    method: 'DELETE',
    path: '/api/accounts/:id/aliases/:aliasId',
    auth: 'session',
    params: AccountAliasParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#accountsdeletealias`,
  },
  {
    id: 'accounts.reindex',
    method: 'POST',
    path: '/api/accounts/:id/reindex',
    auth: 'session',
    params: AccountIdParams,
    responses: { 200: ReindexResult, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#accountsreindex`,
  },
  {
    id: 'accounts.updateNotificationFolders',
    method: 'PUT',
    path: '/api/accounts/:id/notification-folders',
    auth: 'session',
    params: AccountIdParams,
    body: NotificationFoldersBody,
    responses: { 200: Account, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#accountsupdatenotificationfolders`,
  },
  {
    id: 'accounts.test',
    method: 'POST',
    path: '/api/accounts/test',
    auth: 'session',
    body: TestAccountBody,
    responses: {
      200: TestAccountResult,
      400: AccountErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#accountstest`,
  },
  {
    id: 'accounts.setSyncedFolders',
    method: 'PUT',
    path: '/api/accounts/:id/synced-folders',
    auth: 'session',
    params: AccountIdParams,
    body: SyncedFoldersBody,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#accountssetsyncedfolders`,
  },
  {
    id: 'accounts.sendVerification',
    method: 'POST',
    path: '/api/accounts/:id/verification',
    auth: 'session',
    params: AccountIdParams,
    responses: {
      200: VerificationSent,
      400: AccountErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      409: AccountErrorBody,
      429: AccountErrorBody,
      502: AccountErrorBody,
      503: AccountErrorBody,
    },
    spec: `${SPEC}#accountssendverification`,
  },
  {
    id: 'accounts.confirmVerification',
    method: 'POST',
    path: '/api/accounts/:id/verification/confirm',
    auth: 'session',
    params: AccountIdParams,
    body: ConfirmVerificationBody,
    responses: {
      200: VerificationConfirmed,
      400: VerificationCodeError,
      401: ErrorBody,
      404: ErrorBody,
      409: AccountErrorBody,
      429: AccountErrorBody,
    },
    spec: `${SPEC}#accountsconfirmverification`,
  },
]);
