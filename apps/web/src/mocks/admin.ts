// The administration's mock server: users, invites, settings, audit log and status, held in memory so a
// change shows on the next read. Routes not in the contract yet come from `admin/proposedRoutes.ts`.
import { type CallResult, type RouteById, route } from '@plimail/client';
import type { AuthEvent, SystemEmailConfig } from '@plimail/contract';
import { HttpResponse, http, type RequestHandler } from 'msw';
import type { z } from 'zod';
import {
  type AdminStatus,
  type AdminUserX,
  createInviteRoute,
  createUserRoute,
  type InviteRow,
  listUsersRoute,
  revokeUserSessionsRoute,
  statusRoute,
  updateSettingsRoute,
  updateUserRoute,
} from '../admin/proposedRoutes.ts';
import { matchesUser } from '../admin/queries.ts';
import * as fx from './fixtures.ts';
import { body, fail, mockRoute } from './settings/route.ts';

type Event = z.infer<typeof AuthEvent>;
type SystemEmail = z.infer<typeof SystemEmailConfig>;

// Relative to the time of the seed, so pending invites stay pending (Playwright fixes the clock).
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const uid = (n: number) => fx.id(900 + n);

function seedUsers(): AdminUserX[] {
  const base = { avatar: null, hasPassword: true, aiEnabled: false, disabledAt: null };
  return [
    {
      ...base,
      id: fx.me.id,
      username: 'noe',
      created_at: at(60 * 24 * 200),
      isAdmin: true,
      totpEnabled: true,
      lastSeenAt: at(1),
      recoveryEmail: 'noe@example.org',
    },
    {
      ...base,
      id: uid(1),
      username: 'theo',
      created_at: at(60 * 24 * 190),
      isAdmin: true,
      totpEnabled: true,
      lastSeenAt: at(42),
      recoveryEmail: 'theo@example.org',
    },
    {
      ...base,
      id: uid(2),
      username: 'claire',
      created_at: at(60 * 24 * 120),
      isAdmin: false,
      totpEnabled: true,
      lastSeenAt: at(60 * 3),
      recoveryEmail: 'claire.martin@gmail.com',
    },
    {
      ...base,
      id: uid(3),
      username: 'julien',
      created_at: at(60 * 24 * 95),
      isAdmin: false,
      totpEnabled: false,
      lastSeenAt: at(60 * 26),
      recoveryEmail: null,
    },
    {
      ...base,
      id: uid(4),
      username: 'atelier',
      created_at: at(60 * 24 * 60),
      isAdmin: false,
      totpEnabled: false,
      lastSeenAt: at(60 * 24 * 4),
      recoveryEmail: 'contact@atelier-bois.ch',
    },
    {
      ...base,
      id: uid(5),
      username: 'marie',
      created_at: at(60 * 24 * 30),
      isAdmin: false,
      totpEnabled: true,
      lastSeenAt: at(60 * 24 * 12),
      recoveryEmail: 'marie.r@proton.me',
      disabledAt: at(60 * 24 * 10),
    },
    {
      ...base,
      id: uid(6),
      username: 'sam',
      created_at: at(60 * 24 * 2),
      isAdmin: false,
      totpEnabled: false,
      lastSeenAt: null,
      recoveryEmail: null,
    },
  ];
}

function seedInvites(): InviteRow[] {
  const inv = (n: number, email: string, createdAgo: number, days: number, used?: string) => ({
    id: fx.id(950 + n),
    email,
    token: `${'ab12cd34'.repeat(7)}${String(n).padStart(8, '0')}`,
    created_at: at(createdAgo),
    expires_at: new Date(Date.parse(at(createdAgo)) + days * 86_400_000).toISOString(),
    used_at: used ? at(createdAgo - 60) : null,
    used_by_username: used ?? null,
  });
  return [
    inv(1, 'lea.dubois@exemple.ch', 60 * 5, 7),
    inv(2, 'compta@atelier-bois.ch', 60 * 24 * 2, 3),
    inv(3, 'sam@example.org', 60 * 24 * 3, 7, 'sam'),
    inv(4, 'paul.n@outlook.com', 60 * 24 * 20, 7),
  ];
}

function seedEvents(): Event[] {
  const ev = (
    n: number,
    type: string,
    user: string | null,
    ago: number,
    success = true,
    actor: string | null = null,
    ip = '192.168.1.24',
  ) => ({
    id: String(500 - n),
    event_type: type,
    username: user,
    user_id: null,
    actor_username: actor,
    ip,
    success,
    created_at: at(ago),
  });
  return [
    ev(1, 'login', 'noe', 1),
    ev(2, 'login_failed', 'admin', 18, false, null, '203.0.113.7'),
    ev(3, 'login_failed', 'admin', 19, false, null, '203.0.113.7'),
    ev(4, 'login', 'theo', 42, true, null, '203.0.113.24'),
    ev(5, 'admin_invite_create', 'lea.dubois@exemple.ch', 60 * 2, true, 'noe'),
    ev(6, 'login', 'claire', 60 * 3, true, null, '198.51.100.4'),
    {
      ...ev(11, 'admin_mail_update', 'claire', 60 * 4, true, 'noe'),
      detail: 'claire@asso-riviere.example · auth_pass, imap_host · mail.asso-riviere.example:993',
    },
    ev(7, 'admin_totp_disable', 'julien', 60 * 20, true, 'theo'),
    ev(8, 'register', 'sam', 60 * 24 * 2),
    ev(9, 'admin_user_disable', 'marie', 60 * 24 * 10, true, 'noe'),
    ev(10, 'password_change', 'claire', 60 * 24 * 11),
  ];
}

function seedStatus(): AdminStatus {
  return {
    status: 'degraded',
    version: '0.1.0',
    sha: '3f9c2ab',
    startedAt: at(60 * 24 * 3 + 60 * 4),
    services: [
      { id: 'database', state: 'ok', detail: 'PostgreSQL 16.6, 12 ms' },
      { id: 'redis', state: 'ok', detail: null },
      { id: 'engine', state: 'ok', detail: '14 comptes, 3 connexions en pool' },
      { id: 'idle', state: 'degraded', detail: '12 sur 13 comptes IDLE à l’écoute' },
      { id: 'sendQueue', state: 'ok', detail: '0 en attente, 2 programmés' },
      { id: 'push', state: 'ok', detail: '9 abonnements' },
      { id: 'ai', state: 'disabled', detail: 'Aucun fournisseur configuré' },
    ],
    migrations: { applied: 7, latest: '0007_user_disabled', pending: 0 },
    disk: { path: '/data', totalBytes: 64e9, freeBytes: 21.4e9 },
    accounts: [
      {
        accountId: fx.id(11),
        userId: fx.me.id,
        username: 'noe',
        email: 'noe@example.org',
        connected: true,
        idling: true,
        mode: 'idle',
        lastSyncAt: at(0.5),
        lastError: null,
        problem: null,
      },
      {
        accountId: fx.id(12),
        userId: fx.me.id,
        username: 'noe',
        email: 'noe.martin@gmail.com',
        connected: true,
        idling: true,
        mode: 'idle',
        lastSyncAt: at(1),
        lastError: null,
        problem: null,
      },
      {
        accountId: fx.id(13),
        userId: uid(4),
        username: 'atelier',
        email: 'contact@atelier-bois.ch',
        connected: false,
        idling: false,
        mode: 'idle',
        lastSyncAt: at(60 * 5),
        lastError: 'AUTHENTICATIONFAILED Invalid credentials (Failure)',
        problem: 'Authentification refusée par le serveur depuis 5 h',
      },
      {
        accountId: fx.id(14),
        userId: uid(2),
        username: 'claire',
        email: 'claire.martin@gmail.com',
        connected: true,
        idling: true,
        mode: 'idle',
        lastSyncAt: at(2),
        lastError: null,
        problem: null,
      },
      {
        accountId: fx.id(15),
        userId: uid(3),
        username: 'julien',
        email: 'julien@infomaniak.ch',
        connected: true,
        idling: false,
        mode: 'poll',
        lastSyncAt: at(3),
        lastError: null,
        problem: null,
      },
    ],
  };
}

/** What the mock server holds, for tests to look at and change. */
export const adminMock = {
  users: seedUsers(),
  invites: seedInvites(),
  events: seedEvents(),
  settings: { registration_open: 'false', registration_mode: 'invite', mfa_enforcement: 'off' } as Record<
    string,
    string
  >,
  status: seedStatus() as AdminStatus | null,
  /** Sessions closed per user id. */
  revoked: [] as string[],
  /** What the admin must confirm with, and until when the last confirmation counts. */
  reauth: 'password' as 'password' | 'totp' | 'totpSetup' | 'oidc',
  confirmedUntil: null as string | null,
  /** The password or authenticator was set less than an hour ago: it confirms nothing until then (ISO instant). */
  newUntil: null as string | null,
  /** Makes the writes on users and on the system email ask for the confirmation, as the server does. */
  askIdentity: false,
  /** The secret a confirmation must carry (password or code). */
  reauthSecret: 'correct-horse',
  /** The bodies `backupPrepare` and the restore calls received, to check what leaves the browser. */
  prepareBodies: [] as Record<string, unknown>[],
  /** What `backupCheck` says of the files of the chat and of the limit. */
  backupCheck: {} as {
    chatFiles?: { count: number; bytes: number };
    channelFiles?: { count: number; bytes: number };
    maxBytes?: number;
  },
  /** Warnings `backupPrepare` gives before its usual one. */
  prepareWarnings: [] as Record<string, unknown>[],
  restoreCalls: [] as { query: Record<string, string>; passphrase: string | null; bytes: number }[],
  /** The queries of the audit log's downloads, and what the server answers them. */
  exports: [] as Record<string, string>[],
  exportStatus: 200,
  /** The `createInvite` bodies received. */
  inviteBodies: [] as unknown[],
  /** The system email as the server shows it (password masked), or null. */
  systemEmail: null as SystemEmail | null,
  /** The bodies `saveSystemEmail` received, to check what leaves the browser. */
  systemEmailBodies: [] as Record<string, unknown>[],
  /** What `testSystemEmail` answers: null for success, else the error text. No SMTP is ever contacted. */
  systemEmailTestError: null as string | null,
  systemEmailTests: 0,
  /** What the server remembers of the last send or test that failed, as the real one does (until one works). */
  systemEmailFailure: null as { at: string; message: string } | null,
};

const PLAN_HASH = 'a'.repeat(64);
const BACKUP_ID = '0b6f0f6e-6d9b-4c3f-9a53-5b1f2f6a0c11';

/** The dry run's plan for the mock archive: other users exist, so a wipe confirmation is needed. */
export function mockPlan() {
  return {
    dryRun: true as const,
    mode: 'replace' as const,
    backupId: BACKUP_ID,
    createdAt: '2026-12-01T08:30:00.000Z',
    app: { name: 'plimail', version: '0.1.0' },
    includesSecrets: true,
    counts: { user: 3, account: 5, accountAlias: 2, rule: 12 },
    existing: { users: 7, email_accounts: 14, account_aliases: 4 },
    needsWipeConfirm: true,
    alreadyRestored: false,
    staysSignedIn: true,
    warnings: [
      { code: 'passkeys_excluded', message: 'Passkeys are never part of a backup.' },
      { code: 'admins_back', message: 'Will be administrators: bob.', items: ['bob'] },
      { code: 'chat_deleted', message: 'The team chat of this server is deleted.' },
    ],
    planHash: PLAN_HASH,
  };
}

export function resetAdminMocks() {
  adminMock.users = seedUsers();
  adminMock.invites = seedInvites();
  adminMock.events = seedEvents();
  adminMock.settings = { registration_open: 'false', registration_mode: 'invite', mfa_enforcement: 'off' };
  adminMock.status = seedStatus();
  adminMock.revoked = [];
  adminMock.inviteBodies = [];
  adminMock.exports = [];
  adminMock.exportStatus = 200;
  adminMock.systemEmail = null;
  adminMock.systemEmailBodies = [];
  adminMock.systemEmailTestError = null;
  adminMock.systemEmailTests = 0;
  adminMock.systemEmailFailure = null;
  adminMock.reauth = 'password';
  adminMock.confirmedUntil = null;
  adminMock.newUntil = null;
  adminMock.askIdentity = false;
  adminMock.prepareBodies = [];
  adminMock.prepareWarnings = [];
  adminMock.backupCheck = {};
  adminMock.restoreCalls = [];
}

function log(type: string, username: string | null) {
  adminMock.events.unshift({
    id: String(1000 + adminMock.events.length),
    event_type: type,
    username,
    user_id: null,
    actor_username: 'noe',
    ip: '192.168.1.24',
    success: true,
    created_at: new Date().toISOString(),
  });
}

const findUser = (id: string) => adminMock.users.find((u) => u.id === id);
const self = (id: string) => id === fx.me.id;

type Integrations = CallResult<RouteById<'integrations.list'>>;
const noApp = (provider: string) => ({
  clientId: null,
  secretSet: false,
  source: 'none' as const,
  configured: false,
  redirectUri: `https://mail.exemple.ch/oauth/${provider}/callback`,
  scopes: [],
});
const noMicrosoft = (): Integrations['microsoft'] => ({ ...noApp('microsoft'), tenantId: 'common' });
/** The instance's own Microsoft app: none at first. The secret is only counted, as on the server. */
let microsoftApp = noMicrosoft();
export const resetMicrosoftApp = () => {
  microsoftApp = noMicrosoft();
};
const integrations = (): Integrations => ({ google: noApp('google'), microsoft: microsoftApp });

/** The refusal of a sensitive write without a fresh confirmation, or null. */
const unconfirmed = () =>
  adminMock.askIdentity && !adminMock.confirmedUntil
    ? fail(403, 'Confirm your identity first', { code: 'reauth_required' })
    : null;

export const adminHandlers: RequestHandler[] = [
  mockRoute(route('integrations.list'), integrations),
  mockRoute(route('integrations.saveMicrosoft'), async ({ request }) => {
    const b = await body<{ clientId: string; clientSecret?: string | null; tenantId?: string }>(request);
    if (/\s/.test(b.clientId)) return fail(400, 'An application ID is required', { code: 'client_id' });
    const same = microsoftApp.clientId === b.clientId;
    microsoftApp = {
      ...microsoftApp,
      clientId: b.clientId,
      secretSet: b.clientSecret === undefined ? same && microsoftApp.secretSet : b.clientSecret !== null,
      tenantId: (b.tenantId ?? (same ? microsoftApp.tenantId : '')) || 'common',
      source: 'settings',
      configured: true,
    };
    return integrations();
  }),
  mockRoute(route('integrations.deleteMicrosoft'), () => {
    resetMicrosoftApp();
    return integrations();
  }),
  mockRoute(listUsersRoute, ({ request }) => {
    const q = new URL(request.url).searchParams;
    const text = q.get('q') ?? '';
    const offset = Number(q.get('offset') ?? 0);
    const limit = Number(q.get('limit') ?? 100);
    const all = adminMock.users.filter((u) => !text || matchesUser(u, text));
    return { users: all.slice(offset, offset + limit), total: all.length };
  }),
  mockRoute(createUserRoute, async ({ request }) => {
    const b = await body<{ username: string; password: string; isAdmin?: boolean }>(request);
    if (b.password.length < 8) return fail(400, 'Password must be at least 8 characters');
    if (adminMock.users.some((u) => u.username === b.username)) return fail(409, 'Username already taken');
    const refused = b.isAdmin && unconfirmed();
    if (refused) return refused;
    const user: AdminUserX = {
      id: fx.id(980 + adminMock.users.length),
      username: b.username,
      created_at: new Date().toISOString(),
      avatar: null,
      isAdmin: !!b.isAdmin,
      totpEnabled: false,
      lastSeenAt: null,
      recoveryEmail: null,
      hasPassword: true,
      aiEnabled: false,
      disabledAt: null,
    };
    adminMock.users.push(user);
    log('admin_user_create', user.username);
    return { ok: true, user };
  }),
  mockRoute(updateUserRoute, async ({ params, request }) => {
    const id = String(params.id);
    const user = findUser(id);
    if (!user) return fail(404, 'User not found');
    const b = await body<{ isAdmin?: boolean; disabled?: boolean }>(request);
    if (self(id) && b.isAdmin === false) return fail(400, 'Cannot remove your own admin status');
    if (self(id) && b.disabled) return fail(400, 'Cannot disable your own account');
    const refused = b.isAdmin !== undefined && unconfirmed();
    if (refused) return refused;
    if (b.isAdmin !== undefined) user.isAdmin = b.isAdmin;
    if (b.disabled !== undefined) {
      user.disabledAt = b.disabled ? new Date().toISOString() : null;
      log(b.disabled ? 'admin_user_disable' : 'admin_user_enable', user.username);
    } else log('admin_user_update', user.username);
    return { ok: true };
  }),
  mockRoute(route('admin.deleteUser'), ({ params }) => {
    const id = String(params.id);
    if (self(id)) return fail(400, 'Cannot delete your own account');
    const user = findUser(id);
    if (!user) return fail(404, 'User not found');
    const refused = unconfirmed();
    if (refused) return refused;
    adminMock.users = adminMock.users.filter((u) => u.id !== id);
    log('admin_user_delete', user.username);
    return { ok: true };
  }),
  mockRoute(route('admin.disableUserTotp'), ({ params }) => {
    const id = String(params.id);
    if (self(id)) return fail(400, 'Use your account settings to manage your own 2FA.');
    const user = findUser(id);
    if (!user) return fail(404, 'User not found');
    const refused = unconfirmed();
    if (refused) return refused;
    user.totpEnabled = false;
    log('admin_totp_disable', user.username);
    return { ok: true };
  }),
  mockRoute(route('admin.setUserPassword'), async ({ params, request }) => {
    const user = findUser(String(params.id));
    if (!user) return fail(404, 'User not found');
    const b = await body<{ password: string }>(request);
    if (b.password.length < 8) return fail(400, 'Password must be at least 8 characters');
    const refused = unconfirmed();
    if (refused) return refused;
    log('admin_password_set', user.username);
    return { ok: true };
  }),
  mockRoute(revokeUserSessionsRoute, ({ params }) => {
    const id = String(params.id);
    if (self(id)) return fail(400, 'Use your account settings to end your own sessions.');
    const user = findUser(id);
    if (!user) return fail(404, 'User not found');
    const refused = unconfirmed();
    if (refused) return refused;
    adminMock.revoked.push(id);
    log('admin_sessions_revoke', user.username);
    return { ok: true, revoked: 2 };
  }),
  mockRoute(route('admin.getSettings'), () => ({ settings: adminMock.settings })),
  mockRoute(updateSettingsRoute, async ({ request }) => {
    const b = await body<Record<string, unknown>>(request);
    const refused = unconfirmed();
    if (refused) return refused;
    for (const [key, value] of Object.entries(b)) adminMock.settings[key] = String(value);
    log('admin_settings_update', null);
    return { ok: true };
  }),
  mockRoute(route('admin.listInvites'), () => ({
    invites: adminMock.invites,
    total: adminMock.invites.length,
  })),
  mockRoute(createInviteRoute, async ({ request }) => {
    const b = await body<{ email: string; expiresInDays?: number }>(request);
    adminMock.inviteBodies.push(b);
    if (!/^\S+@\S+\.\S+$/.test(b.email)) return fail(400, 'Valid email address required');
    const token = 'f3'.repeat(32);
    adminMock.invites.unshift({
      id: fx.id(970 + adminMock.invites.length),
      email: b.email.toLowerCase(),
      token,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + (b.expiresInDays ?? 7) * 86_400_000).toISOString(),
      used_at: null,
      used_by_username: null,
    });
    log('admin_invite_create', b.email);
    return {
      ok: true,
      inviteUrl: `https://mail.example.org/register?invite=${token}`,
      emailSent: false,
      emailError: 'Mail server error. Check your SMTP account settings.',
    };
  }),
  mockRoute(route('admin.deleteInvite'), ({ params }) => {
    adminMock.invites = adminMock.invites.filter((i) => i.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('admin.getSystemEmail'), () => ({
    config: adminMock.systemEmail,
    lastFailure: adminMock.systemEmail ? adminMock.systemEmailFailure : null,
  })),
  mockRoute(route('admin.saveSystemEmail'), async ({ request }) => {
    const b = await body<Record<string, unknown>>(request);
    adminMock.systemEmailBodies.push(b);
    if (!b.host || !b.user) return fail(400, 'SMTP host and username are required');
    const refused = unconfirmed();
    if (refused) return refused;
    const user = String(b.user);
    const stored = adminMock.systemEmail;
    if (
      !b.pass &&
      stored?.pass &&
      (b.host !== stored.host || Number(b.port) !== stored.port || user !== stored.user)
    )
      return fail(400, 'Enter the SMTP password again to change the server.', { code: 'password_required' });
    adminMock.systemEmailFailure = null;
    adminMock.systemEmail = {
      host: String(b.host),
      port: Number(b.port) || 587,
      tls: 'STARTTLS',
      user,
      pass: b.pass || adminMock.systemEmail?.pass ? '••••••••' : '',
      fromName: String(b.fromName || 'Plimail'),
      fromEmail: String(b.fromEmail || user),
    };
    return { ok: true };
  }),
  mockRoute(route('admin.testSystemEmail'), () => {
    adminMock.systemEmailTests += 1;
    adminMock.systemEmailFailure = adminMock.systemEmailTestError
      ? { at: new Date().toISOString(), message: adminMock.systemEmailTestError }
      : null;
    return adminMock.systemEmailTestError ? fail(400, adminMock.systemEmailTestError) : { ok: true };
  }),
  mockRoute(route('admin.deleteSystemEmail'), () => {
    const refused = unconfirmed();
    if (refused) return refused;
    adminMock.systemEmail = null;
    return { ok: true };
  }),
  mockRoute(route('admin.backupReauth'), () => ({
    reauth: adminMock.reauth,
    ...(adminMock.newUntil && { newUntil: adminMock.newUntil }),
    confirmedUntil: adminMock.confirmedUntil,
  })),
  mockRoute(route('admin.backupConfirm'), async ({ request }) => {
    const b = await body<{ password?: string; totpCode?: string }>(request);
    if (adminMock.newUntil)
      return fail(400, 'This was changed less than an hour ago and cannot confirm your identity yet.', {
        code: 'means_too_new',
        reauth: adminMock.reauth,
      });
    if (String(b.password ?? b.totpCode ?? '') !== adminMock.reauthSecret) {
      return fail(400, 'Incorrect password', { reauth: adminMock.reauth });
    }
    adminMock.confirmedUntil = new Date(Date.now() + 5 * 60_000).toISOString();
    return { confirmedUntil: adminMock.confirmedUntil };
  }),
  mockRoute(route('admin.backupCheck'), () => ({ ok: true as const, ...adminMock.backupCheck })),
  mockRoute(route('admin.backupPrepare'), async ({ request }) => {
    const b = await body<Record<string, unknown>>(request);
    adminMock.prepareBodies.push(b);
    if (!adminMock.confirmedUntil) {
      return fail(403, 'Confirm it is you before a backup or a restore.', { code: 'reauth_required' });
    }
    return {
      token: 'f'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      filename: 'plimail-backup-2026-12-07.tar.gz',
      backupId: BACKUP_ID,
      size: 48_213,
      includesSecrets: b.includeSecrets !== false,
      counts: {
        user: 7,
        account: 14,
        accountAlias: 4,
        ...(adminMock.backupCheck.chatFiles && { chatFile: 3 }),
      },
      warnings: [
        ...adminMock.prepareWarnings,
        { code: 'passkeys_excluded', message: 'Passkeys are never part of a backup.' },
      ],
    };
  }),
  http.post('*/api/admin/backup/restore', async ({ request }) => {
    const q = Object.fromEntries(new URL(request.url).searchParams);
    adminMock.restoreCalls.push({
      query: q,
      passphrase: request.headers.get('x-backup-passphrase'),
      bytes: (await request.arrayBuffer()).byteLength,
    });
    if (request.headers.get('x-backup-passphrase') === encodeURIComponent('wrong-passphrase-1')) {
      return fail(400, 'Wrong passphrase', { code: 'wrong_passphrase' });
    }
    if (q.dryRun) return HttpResponse.json(mockPlan());
    if (q.planHash !== PLAN_HASH) return fail(400, 'A plan is required', { code: 'plan_required' });
    if (mockPlan().needsWipeConfirm && q.confirm !== 'wipe') {
      return fail(409, 'Confirm the wipe', { code: 'wipe_required' });
    }
    const lines = [
      { kind: 'user', rows: 3 },
      { kind: 'account', rows: 8 },
      {
        ok: true,
        mode: 'replace',
        backupId: BACKUP_ID,
        rows: 20,
        counts: { user: 3, account: 5, accountAlias: 2, rule: 12 },
        alreadyRestored: false,
        signedOut: false,
      },
    ];
    return new HttpResponse(`${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
  }),
  mockRoute(route('admin.exportAuthEvents'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    adminMock.exports.push(Object.fromEntries(q));
    if (adminMock.exportStatus !== 200)
      return fail(adminMock.exportStatus, 'Too many downloads. Try again later.');
    const format = q.get('format') ?? 'csv';
    return new HttpResponse(format === 'csv' ? '\uFEFFcreated_at_utc;event_type\r\n' : '[]', {
      headers: {
        'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="plimail-audit-2026-12-01.${format}"`,
      },
    });
  }),
  mockRoute(route('admin.getAuthEvents'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    const [kind, from, to] = [q.get('kind'), q.get('from'), q.get('to')];
    const events = adminMock.events.filter((e) => {
      const admin = e.event_type.startsWith('admin_');
      if (kind === 'failed' ? e.success : kind === 'admin' ? !admin : kind === 'signin' && admin)
        return false;
      return (!from || e.created_at >= from) && (!to || e.created_at < to);
    });
    const offset = Number(q.get('offset') ?? 0);
    const limit = Number(q.get('limit') ?? 100);
    return { events: events.slice(offset, offset + limit), total: events.length };
  }),
  mockRoute(statusRoute, () => adminMock.status ?? fail(404, 'Not found')),
];
