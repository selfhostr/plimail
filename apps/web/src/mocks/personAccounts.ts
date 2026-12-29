// The mock server of a person's page in the administration (`adminAccounts.*`): two people have accounts, one of
// them with errors; everybody else has none. Every write needs the confirmation `adminMock.confirmedUntil` holds.
import { route } from '@plimail/client';
import type { AdminDavAccount, AdminMailAccount } from '@plimail/contract';
import type { RequestHandler } from 'msw';
import type { z } from 'zod';
import { adminMock } from './admin.ts';
import * as fx from './fixtures.ts';
import { body, fail, mockRoute } from './settings/route.ts';

type Mail = z.input<typeof AdminMailAccount>;
type Dav = z.input<typeof AdminDavAccount>;
type Accounts = { mail: Mail[]; caldav: Dav[]; carddav: Dav[] };

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const CLAIRE = fx.id(902);
const JULIEN = fx.id(903);
let next = 0;
const newId = () => fx.id(8000 + next++);

const mailAccount = (over: Partial<Mail>): Mail => ({
  id: newId(),
  name: 'Atelier',
  sender_name: null,
  email_address: 'claire@atelier-bois.ch',
  color: '#3b82f6',
  protocol: 'imap',
  imap_host: 'imap.atelier-bois.ch',
  imap_port: 993,
  imap_tls: true,
  imap_skip_tls_verify: false,
  smtp_host: 'smtp.atelier-bois.ch',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  auth_user: 'claire@atelier-bois.ch',
  smtp_auth_user: null,
  oauth_provider: null,
  enabled: true,
  sync_error_code: null,
  sync_status: {
    last_success_at: ago(4),
    last_error_at: null,
    last_error_reason: null,
    last_error_message: null,
  },
  smtp_own_password: false,
  verified: true,
  verification: null,
  ...over,
});

function seed(): Record<string, Accounts> {
  next = 0;
  return {
    [CLAIRE]: {
      mail: [
        mailAccount({}),
        mailAccount({
          name: 'Association',
          email_address: 'claire@asso-riviere.example',
          color: '#f59e0b',
          imap_host: 'mail.asso-riviere.example',
          smtp_own_password: true,
          sync_error_code: 'auth_failed',
          sync_status: {
            last_success_at: ago(60 * 26),
            last_error_at: ago(12),
            last_error_reason: 'auth_refused',
            last_error_message: 'The server refused the login: check the user name and password.',
          },
        }),
        mailAccount({
          name: 'Privé',
          email_address: 'claire.martin@gmail.com',
          color: '#10b981',
          imap_host: 'imap.gmail.com',
          oauth_provider: 'google',
        }),
      ],
      caldav: [
        {
          id: newId(),
          name: 'Agenda de l’atelier',
          serverUrl: 'https://cloud.atelier-bois.ch/dav/',
          username: 'claire',
          lastSyncAt: ago(9),
          errorReason: null,
          count: 3,
        },
      ],
      carddav: [
        {
          id: newId(),
          name: 'Contacts',
          serverUrl: 'https://cloud.atelier-bois.ch/dav/',
          username: 'claire',
          lastSyncAt: ago(60 * 30),
          errorReason: 'unreachable',
          count: 1,
        },
      ],
    },
  };
}

const empty = (): Accounts => ({ mail: [], caldav: [], carddav: [] });

/** What the tests read and set. */
export const personMock = {
  accounts: seed(),
  exempt: new Set<string>(),
  enforced: true,
  calls: [] as { route: string; user: string; body?: unknown }[],
};

export function resetPersonMock() {
  personMock.accounts = seed();
  personMock.exempt = new Set([JULIEN]);
  personMock.enforced = true;
  personMock.calls = [];
}
resetPersonMock();

type Params = Record<string, string | readonly string[] | undefined>;
const userOf = (params: Params) => adminMock.users.find((u) => u.id === params.id);
const gone = () => fail(404, 'User not found', { code: 'user_gone' });
const unconfirmed = () => fail(403, 'Confirm your identity first', { code: 'reauth_required' });
const accountsOf = (params: Params): Accounts => {
  const id = String(params.id);
  personMock.accounts[id] ??= empty();
  return personMock.accounts[id];
};
const connection = (b: Record<string, unknown>) =>
  (b.auth_pass === 'wrong'
    ? { ok: false, code: 'auth_failed', error: 'Invalid credentials' }
    : { ok: true }) as { ok: true };

const CONNECTION = ['imap_host', 'imap_port', 'smtp_host', 'smtp_port', 'smtp_tls', 'auth_user'] as const;

/** The password to type again, as the server decides it. */
function missing(acc: Mail, b: Record<string, unknown>) {
  const changed = CONNECTION.some((key) => key in b && String(b[key] ?? '') !== String(acc[key] ?? ''));
  if (changed && !b.auth_pass) return fail(400, 'Type the password again', { code: 'password_required' });
  if (changed && acc.smtp_own_password && !b.smtp_auth_pass)
    return fail(400, 'Type the SMTP password again', { code: 'smtp_password_required' });
  return null;
}

const dav = (kind: 'Caldav' | 'Carddav'): RequestHandler[] => {
  const list = (params: Params) => accountsOf(params)[kind === 'Caldav' ? 'caldav' : 'carddav'];
  const find = (params: Params) => list(params).find((x) => x.id === params.accountId);
  return [
    mockRoute(route(`adminAccounts.list${kind}`), ({ params }) => (userOf(params) ? list(params) : gone())),
    mockRoute(route(`adminAccounts.add${kind}`), async ({ params, request }) => {
      const b = await body<Record<string, string>>(request);
      if (!userOf(params)) return gone();
      if (!adminMock.confirmedUntil) return unconfirmed();
      personMock.calls.push({ route: `add${kind}`, user: String(params.id), body: b });
      if (b.password === 'wrong') return fail(400, 'Authentication failed', { code: 'auth_refused' });
      const acc: Dav = {
        id: newId(),
        name: b.name ?? new URL(b.serverUrl ?? 'https://x.test').host,
        serverUrl: b.serverUrl ?? '',
        username: b.username ?? '',
        lastSyncAt: null,
        errorReason: null,
        count: 0,
      };
      list(params).push(acc);
      return acc;
    }),
    mockRoute(route(`adminAccounts.update${kind}`), async ({ params, request }) => {
      const b = await body<{ name?: string }>(request);
      const acc = find(params);
      if (!acc) return fail(404, 'Account not found');
      if (!adminMock.confirmedUntil) return unconfirmed();
      personMock.calls.push({ route: `update${kind}`, user: String(params.id), body: b });
      if (b.name) acc.name = b.name;
      return acc;
    }),
    mockRoute(route(`adminAccounts.test${kind}`), ({ params }) => {
      const acc = find(params);
      if (!acc) return fail(404, 'Account not found');
      return acc.errorReason ? { ok: false, reason: acc.errorReason } : { ok: true };
    }),
    mockRoute(route(`adminAccounts.sync${kind}`), ({ params }) => {
      const acc = find(params);
      if (!acc) return fail(404, 'Account not found');
      if (acc.errorReason) return { ok: false, reason: acc.errorReason };
      acc.lastSyncAt = new Date().toISOString();
      return { ok: true };
    }),
    mockRoute(route(`adminAccounts.remove${kind}`), ({ params }) => {
      const all = list(params);
      const at = all.findIndex((x) => x.id === params.accountId);
      if (at < 0) return fail(404, 'Account not found');
      if (!adminMock.confirmedUntil) return unconfirmed();
      all.splice(at, 1);
      return { ok: true };
    }),
  ];
};

const findMail = (params: Params) => accountsOf(params).mail.find((x) => x.id === params.accountId);

export const personHandlers: RequestHandler[] = [
  // Before `/:accountId`, which would take these words for an id.
  mockRoute(route('adminAccounts.autodiscover'), async ({ request }) => {
    const { email } = await body<{ email: string }>(request);
    const domain = email.split('@')[1] ?? '';
    if (!domain) return fail(400, 'A valid email address is required');
    const google = domain === 'gmail.com';
    const microsoft = domain === 'outlook.com';
    return {
      source: 'autoconfig',
      domain,
      imap: { host: `imap.${domain}`, port: 993, tls: 'SSL' },
      smtp: { host: `smtp.${domain}`, port: 587, tls: 'STARTTLS' },
      username: email,
      smtpUsername: null,
      oauth: google ? 'google' : microsoft ? 'microsoft' : null,
      provider: google ? 'google' : microsoft ? 'microsoft' : 'imap',
      oauthAvailable: false,
      // Signing in at the provider is the person's own.
      signIn: microsoft ? 'unavailable' : 'password',
      microsoftAccount: microsoft ? 'personal' : null,
      caldavUrl: null,
    };
  }),
  mockRoute(route('adminAccounts.testMail'), async ({ params, request }) => {
    const b = await body<Record<string, unknown>>(request);
    personMock.calls.push({ route: 'testMail', user: String(params.id), body: b });
    const acc = accountsOf(params).mail.find((x) => x.id === b.accountId);
    const refused = acc && missing(acc, b);
    if (refused) return refused;
    return { ok: true, imap: connection(b), smtp: b.smtp_host ? connection(b) : null };
  }),
  mockRoute(route('adminAccounts.getUser'), ({ params }) => {
    const user = userOf(params);
    if (!user) return gone();
    const { disabledAt: _d, ...plain } = user;
    return {
      ...plain,
      mfaEnforced: personMock.enforced,
      mfaExempt: !user.totpEnabled && personMock.exempt.has(user.id),
    };
  }),
  mockRoute(route('adminAccounts.setMfa'), async ({ params, request }) => {
    const { exempt } = await body<{ exempt: boolean }>(request);
    if (!userOf(params)) return gone();
    if (!adminMock.confirmedUntil) return unconfirmed();
    personMock.calls.push({ route: 'setMfa', user: String(params.id), body: { exempt } });
    if (exempt) personMock.exempt.add(String(params.id));
    else personMock.exempt.delete(String(params.id));
    return { ok: true };
  }),
  mockRoute(route('adminAccounts.listMail'), ({ params }) =>
    userOf(params) ? accountsOf(params).mail : gone(),
  ),
  mockRoute(route('adminAccounts.createMail'), async ({ params, request }) => {
    const b = await body<Record<string, unknown>>(request);
    if (!userOf(params)) return gone();
    if (!adminMock.confirmedUntil) return unconfirmed();
    personMock.calls.push({ route: 'createMail', user: String(params.id), body: b });
    const { auth_pass: _p, smtp_auth_pass: _s, ...shown } = b;
    const acc = mailAccount({ ...(shown as Partial<Mail>), sync_status: undefined });
    accountsOf(params).mail.push(acc);
    return acc;
  }),
  mockRoute(route('adminAccounts.updateMail'), async ({ params, request }) => {
    const b = await body<Record<string, unknown>>(request);
    const acc = findMail(params);
    if (!acc) return fail(404, 'Account not found');
    if (!adminMock.confirmedUntil) return unconfirmed();
    const refused = missing(acc, b);
    if (refused) return refused;
    personMock.calls.push({ route: 'updateMail', user: String(params.id), body: b });
    const { auth_pass: _p, smtp_auth_pass: _s, ...shown } = b;
    return Object.assign(acc, shown);
  }),
  mockRoute(route('adminAccounts.removeMail'), ({ params }) => {
    const acc = findMail(params);
    if (!acc) return fail(404, 'Account not found');
    if (!adminMock.confirmedUntil) return unconfirmed();
    const all = accountsOf(params).mail;
    all.splice(all.indexOf(acc), 1);
    return { ok: true };
  }),
  mockRoute(route('adminAccounts.reconnectMail'), ({ params }) => {
    const acc = findMail(params);
    if (!acc) return fail(404, 'Account not found');
    return acc.sync_error_code
      ? { connection: 'failed' as const, code: acc.sync_error_code }
      : { connection: 'connected' as const };
  }),
  mockRoute(route('adminAccounts.verifyMail'), ({ params }) => {
    const acc = findMail(params);
    if (!acc) return fail(404, 'Account not found');
    personMock.calls.push({ route: 'verifyMail', user: String(params.id) });
    acc.verification = 'checking';
    return { sent: true as const };
  }),
  mockRoute(route('adminAccounts.discoverDav'), async ({ params, request }) => {
    const { accountId } = await body<{ accountId: string }>(request);
    const acc = accountsOf(params).mail.find((x) => x.id === accountId);
    if (!acc) return fail(404, 'Account not found');
    const domain = acc.email_address.split('@')[1];
    const found =
      domain === 'cloud.test'
        ? { serverUrl: 'https://cloud.test/dav/', source: 'well-known' as const, provider: null }
        : null;
    return { caldav: found, carddav: found, suggestions: [], authFailed: false };
  }),
  mockRoute(route('adminAccounts.mailForCaldav'), ({ params }) =>
    accountsOf(params)
      .mail.filter((m) => !m.oauth_provider)
      .map((m) => ({
        id: m.id,
        email: m.email_address,
        host: m.imap_host ?? '',
        username: m.auth_user ?? '',
        connected: !m.sync_error_code,
      })),
  ),
  mockRoute(route('adminAccounts.addCaldavFromMail'), async ({ params, request }) => {
    const b = await body<{ accountId: string; serverUrl?: string }>(request);
    if (!adminMock.confirmedUntil) return unconfirmed();
    const acc = accountsOf(params).mail.find((x) => x.id === b.accountId);
    if (!acc) return fail(404, 'Account not found');
    const made: Dav = {
      id: newId(),
      name: acc.email_address,
      serverUrl: b.serverUrl ?? `https://${acc.imap_host}/`,
      username: acc.auth_user ?? '',
      lastSyncAt: null,
      errorReason: null,
      count: 0,
    };
    accountsOf(params).caldav.push(made);
    return made;
  }),
  ...dav('Caldav'),
  ...dav('Carddav'),
];
