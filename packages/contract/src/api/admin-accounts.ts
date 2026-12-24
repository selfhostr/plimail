// What an administrator of the instance does for one person (specs/api/admin.md#admin-user-accounts): their page,
// their mail, CalDAV and CardDAV accounts, and the two-factor exception. The account routes run the person's own
// routes (accounts.md, calendar.md, address-books.md, dav-discovery.md) as that person; what differs is here: fewer
// fields in, only the configuration and the state out. No password, no name of a calendar, folder or contact, and no
// text a server wrote after the sign-in, is ever in an answer.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody } from '../common.ts';
import { defineRoutes, type RouteContract } from '../route.ts';
import {
  Account,
  AccountRemoved,
  AutodiscoverBody,
  AutodiscoverResult,
  CreateAccountBody,
  RemoveAccountQuery,
  TestAccountBody,
  TestAccountResult,
  UpdateAccountBody,
} from './accounts.ts';
import { AdminUser } from './admin.ts';
import { MailAccountForCalendar } from './calendar.ts';
import { DavDiscoverBody, DavDiscoveryResult } from './dav-discovery.ts';

const SPEC = 'specs/api/admin.md#admin-user-accounts';

const UserParams = z.object({ id: z.string() });
const AccountParams = z.object({ id: z.string(), accountId: z.string() });

/** `code`: `reauth_required` (confirm it is you, `admin.backupConfirm`), or `browser_only` (an app or a token). */
const Forbidden = ErrorBody.extend({ code: z.string().optional() });
/** `code: "user_gone"` when the person does not exist (any more); without it, the account does not. */
const Missing = ErrorBody.extend({ code: z.string().optional() });
const Refused = ErrorBody.extend({ code: z.string().optional() });
const guarded = { 401: ErrorBody, 403: Forbidden, 404: Missing } as const;

/** The person, with what the server asks of them at sign-in. */
export const AdminUserDetail = AdminUser.extend({
  /** `mfa_enforcement` is `required` on this server. */
  mfaEnforced: z.boolean(),
  /** Two-factor is not required of this person. Ends by itself when they turn theirs on. */
  mfaExempt: z.boolean(),
});

/** The configuration and the state of a mail account: no signature, folder, copy address or server text. */
export const AdminMailAccount = Account.pick({
  id: true,
  name: true,
  sender_name: true,
  email_address: true,
  color: true,
  protocol: true,
  imap_host: true,
  imap_port: true,
  imap_tls: true,
  imap_skip_tls_verify: true,
  smtp_host: true,
  smtp_port: true,
  smtp_tls: true,
  auth_user: true,
  smtp_auth_user: true,
  oauth_provider: true,
  enabled: true,
  sync_error_code: true,
  sync_status: true,
  verified: true,
  verification: true,
})
  .extend({
    /** The account has a password of its own for SMTP (else the IMAP one is used). */
    smtp_own_password: z.boolean(),
  })
  .strict();

export const AdminCreateMailBody = CreateAccountBody.pick({
  name: true,
  email_address: true,
  sender_name: true,
  color: true,
  protocol: true,
  jmap_session_url: true,
  jmap_token: true,
  imap_host: true,
  imap_port: true,
  imap_skip_tls_verify: true,
  smtp_host: true,
  smtp_port: true,
  smtp_tls: true,
  auth_user: true,
  auth_pass: true,
  smtp_auth_user: true,
  smtp_auth_pass: true,
}).strict();

/**
 * Any change of a server, port, encryption or username needs the password typed again (`password_required`; for
 * the SMTP side of an account with its own SMTP password, that one too: `smtp_password_required`).
 */
export const AdminUpdateMailBody = UpdateAccountBody.pick({
  name: true,
  sender_name: true,
  color: true,
  enabled: true,
  auth_user: true,
  auth_pass: true,
  imap_host: true,
  imap_port: true,
  imap_skip_tls_verify: true,
  smtp_host: true,
  smtp_port: true,
  smtp_tls: true,
  smtp_auth_user: true,
  smtp_auth_pass: true,
}).strict();

export const AdminTestMailBody = TestAccountBody.strict();

export const AdminReconnectResult = z.strictObject({
  connection: z.enum(['connected', 'connecting', 'failed']),
  /** As `sync_error_code`, when it failed. */
  code: z.string().optional(),
});

/** Why a CalDAV or CardDAV account does not sync, never the text of the error: it can name a calendar. */
export const DavErrorReason = z.enum(['auth_refused', 'unreachable', 'not_found', 'sync_failed']);
export type DavErrorReason = z.infer<typeof DavErrorReason>;

export const AdminDavAccount = z.strictObject({
  id: z.string(),
  name: z.string(),
  /** Without a username or password it may hold. */
  serverUrl: z.string(),
  username: z.string(),
  lastSyncAt: z.string().nullable(),
  errorReason: DavErrorReason.nullable(),
  /** Calendars or address books found. */
  count: z.number().int(),
});

const DavText = z.string().max(2000);
export const AdminAddDavBody = z.strictObject({
  serverUrl: DavText.optional(),
  username: DavText.optional(),
  password: z.string().max(1000).optional(),
  name: DavText.optional(),
  /** The stored password of this mail account of theirs instead of a typed one: to its own servers only. */
  mailAccountId: z.string().max(100).optional(),
  /** As in `calendar.addAccount`. */
  confirmPassword: z.string().max(1000).optional(),
});

export const AdminAddCaldavFromMailBody = z.strictObject({
  accountId: z.string().max(100),
  serverUrl: DavText.optional(),
  confirmPassword: z.string().max(1000).optional(),
});

/** The server and the username of a saved account do not change: another server is another account. */
export const AdminUpdateDavBody = z.strictObject({
  name: DavText.optional(),
  password: z.string().max(1000).optional(),
});

export const AdminTestDavBody = z.strictObject({ password: z.string().max(1000).optional() });

/** `reason` when `ok` is false. */
export const AdminDavOutcome = z.strictObject({ ok: z.boolean(), reason: DavErrorReason.optional() });

const base = '/api/admin/users/:id';

const davRoutes = <const K extends 'Caldav' | 'Carddav', const P extends 'caldav' | 'carddav'>(
  kind: K,
  path: P,
) =>
  [
    {
      id: `adminAccounts.list${kind}`,
      method: 'GET',
      path: `${base}/${path}`,
      auth: 'session',
      params: UserParams,
      responses: { 200: z.array(AdminDavAccount), 400: Refused, ...guarded },
      spec: SPEC,
    },
    {
      id: `adminAccounts.add${kind}`,
      method: 'POST',
      path: `${base}/${path}`,
      auth: 'session',
      params: UserParams,
      body: AdminAddDavBody,
      responses: { 200: AdminDavAccount, 400: Refused, ...guarded, 429: ErrorBody },
      spec: SPEC,
    },
    {
      id: `adminAccounts.update${kind}`,
      method: 'PATCH',
      path: `${base}/${path}/:accountId`,
      auth: 'session',
      params: AccountParams,
      body: AdminUpdateDavBody,
      responses: { 200: AdminDavAccount, 400: Refused, ...guarded },
      spec: SPEC,
    },
    {
      id: `adminAccounts.test${kind}`,
      method: 'POST',
      path: `${base}/${path}/:accountId/test`,
      auth: 'session',
      params: AccountParams,
      body: AdminTestDavBody,
      responses: { 200: AdminDavOutcome, 400: Refused, ...guarded, 429: ErrorBody },
      spec: SPEC,
    },
    {
      id: `adminAccounts.sync${kind}`,
      method: 'POST',
      path: `${base}/${path}/:accountId/sync`,
      auth: 'session',
      params: AccountParams,
      responses: { 200: AdminDavOutcome, 400: Refused, ...guarded, 409: ErrorBody, 429: ErrorBody },
      spec: SPEC,
    },
    {
      id: `adminAccounts.remove${kind}`,
      method: 'DELETE',
      path: `${base}/${path}/:accountId`,
      auth: 'session',
      params: AccountParams,
      responses: { 200: OkBody, 400: Refused, ...guarded },
      spec: SPEC,
    },
  ] as const satisfies readonly RouteContract[];

export const adminAccountsRoutes = defineRoutes([
  {
    id: 'adminAccounts.getUser',
    method: 'GET',
    path: base,
    auth: 'session',
    params: UserParams,
    responses: { 200: AdminUserDetail, 400: Refused, ...guarded },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.setMfa',
    method: 'PUT',
    path: `${base}/mfa-exemption`,
    auth: 'session',
    params: UserParams,
    body: z.strictObject({ exempt: z.boolean() }),
    /** 409 `mfa_active`: their two-factor is on, there is nothing to exempt. */
    responses: { 200: OkBody, 400: Refused, ...guarded, 409: CodedErrorBody },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.listMail',
    method: 'GET',
    path: `${base}/mail-accounts`,
    auth: 'session',
    params: UserParams,
    responses: { 200: z.array(AdminMailAccount), 400: Refused, ...guarded },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.createMail',
    method: 'POST',
    path: `${base}/mail-accounts`,
    auth: 'session',
    params: UserParams,
    body: AdminCreateMailBody,
    responses: { 200: AdminMailAccount, 400: Refused, ...guarded, 429: ErrorBody, 500: ErrorBody },
    spec: SPEC,
  },
  {
    /** `oauthAvailable` is always false: only the person can sign in at Google or Microsoft. */
    id: 'adminAccounts.autodiscover',
    method: 'POST',
    path: `${base}/mail-accounts/autodiscover`,
    auth: 'session',
    params: UserParams,
    body: AutodiscoverBody,
    responses: { 200: AutodiscoverResult, 400: Refused, ...guarded, 429: ErrorBody, 502: ErrorBody },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.testMail',
    method: 'POST',
    path: `${base}/mail-accounts/test`,
    auth: 'session',
    params: UserParams,
    body: AdminTestMailBody,
    responses: { 200: TestAccountResult, 400: Refused, ...guarded, 429: ErrorBody },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.updateMail',
    method: 'PATCH',
    path: `${base}/mail-accounts/:accountId`,
    auth: 'session',
    params: AccountParams,
    body: AdminUpdateMailBody,
    responses: { 200: AdminMailAccount, 400: Refused, ...guarded },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.removeMail',
    method: 'DELETE',
    path: `${base}/mail-accounts/:accountId`,
    auth: 'session',
    params: AccountParams,
    query: RemoveAccountQuery,
    responses: { 200: AccountRemoved, 400: Refused, ...guarded, 500: ErrorBody },
    spec: SPEC,
  },
  {
    /** Signs in to the server again and syncs, now. */
    id: 'adminAccounts.reconnectMail',
    method: 'POST',
    path: `${base}/mail-accounts/:accountId/reconnect`,
    auth: 'session',
    params: AccountParams,
    responses: { 200: AdminReconnectResult, 400: Refused, ...guarded, 429: ErrorBody },
    spec: SPEC,
  },
  {
    /**
     * Sends the code that proves the address, as `accounts.sendVerification`: to the address, read back by the
     * server from the person's own mailbox. A code it does not find is typed by the person, never here.
     */
    id: 'adminAccounts.verifyMail',
    method: 'POST',
    path: `${base}/mail-accounts/:accountId/verification`,
    auth: 'session',
    params: AccountParams,
    responses: {
      200: z.strictObject({ sent: z.literal(true) }),
      400: Refused,
      ...guarded,
      409: Refused,
      429: Refused,
      502: Refused,
      503: Refused,
    },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.discoverDav',
    method: 'POST',
    path: `${base}/dav-discovery`,
    auth: 'session',
    params: UserParams,
    body: DavDiscoverBody,
    responses: { 200: DavDiscoveryResult, 400: Refused, ...guarded, 429: ErrorBody },
    spec: SPEC,
  },
  {
    /** The mail accounts whose password can also open their calendar. */
    id: 'adminAccounts.mailForCaldav',
    method: 'GET',
    path: `${base}/caldav-mail-accounts`,
    auth: 'session',
    params: UserParams,
    responses: { 200: z.array(MailAccountForCalendar), 400: Refused, ...guarded },
    spec: SPEC,
  },
  {
    id: 'adminAccounts.addCaldavFromMail',
    method: 'POST',
    path: `${base}/caldav-from-mail`,
    auth: 'session',
    params: UserParams,
    body: AdminAddCaldavFromMailBody,
    responses: { 200: AdminDavAccount, 400: Refused, ...guarded, 429: ErrorBody },
    spec: SPEC,
  },
  ...davRoutes('Caldav', 'caldav'),
  ...davRoutes('Carddav', 'carddav'),
]);
