// The mock server of Réglages > Accounts: mail accounts (with sync errors, a disabled one, aliases,
// autodiscover, reconnect), CalDAV accounts and CardDAV accounts, all with state.
import { route } from '@plimail/client';
import type { AccountAlias, AccountWithAliases, CalendarAccount } from '@plimail/contract';
import type { RequestHandler } from 'msw';
import type { z } from 'zod';
import type { CarddavAccount } from '../../settings/kit/addressBooks.ts';
import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

type MailAccount = z.input<typeof AccountWithAliases>;
type Alias = z.input<typeof AccountAlias>;
type Cal = z.input<typeof CalendarAccount>;

/**
 * The sign-in with a code under way. What Microsoft answers follows the address typed before it (`typed`):
 * `refus@`, `expire@`, `autre@` (signed in with another account) and `imap@` (IMAP still off at Outlook.com, on at the
 * second try); any other is granted at the second check.
 */
let microsoft: { id: string; accountId: string | null; checks: number } | null = null;
let typed = '';
const imapAllowed = new Set<string>();

const NOW = '2026-11-30T08:00:00.000Z';
const uid = (n: number) => fx.id(9000 + n);

let mail: MailAccount[] = [];
let passwords: Record<string, string> = {};
let caldav: Cal[] = [];
let carddav: CarddavAccount[] = [];
let next = 1;
/** Ids of the accounts created through the mock, for `createdMailAccounts`. */
const created = new Set<string>();
/**
 * Which provider sign-ins the mock server offers (`accounts.autodiscover` says so). Google and Microsoft 365 are off,
 * as on a fresh install; the code of the personal Microsoft accounts is part of every release.
 */
export const oauthOffered = { google: false, microsoft: false, code: true };
/** What the mock saw, newest last: tests read the bodies the screen sent. */
export const accountCalls: { route: string; id?: string; body?: unknown }[] = [];

/** The mail server does not stop its filters when an account is deleted. */
export const filtersStuck = { on: false };

function seed() {
  filtersStuck.on = false;
  next = 1;
  created.clear();
  accountCalls.length = 0;
  oauthOffered.google = false;
  oauthOffered.microsoft = false;
  oauthOffered.code = true;
  microsoft = null;
  typed = '';
  imapAllowed.clear();
  mail = fx.accounts.map((acc) => ({ ...acc, aliases: [...acc.aliases] }));
  const proton = mail[3];
  if (proton) {
    proton.sync_error = 'Invalid credentials (Failure)';
    proton.sync_error_code = 'auth_failed';
    proton.last_sync = '2026-11-29T09:00:00.000Z';
    proton.sync_status = {
      last_success_at: '2026-11-29T09:00:00.000Z',
      last_error_at: '2026-11-30T07:40:00.000Z',
      last_error_reason: 'auth_refused',
      last_error_message: 'The server refused the login: check the user name and password.',
    };
  }
  const asso = mail[4];
  if (asso) asso.enabled = false;
  const perso = mail[0];
  if (perso) {
    perso.aliases = [
      {
        id: uid(500),
        account_id: perso.id,
        name: 'Noé (pro)',
        email: 'noe+pro@perso.test',
        reply_to: null,
        signature: null,
        signature_id: null,
        created_at: NOW,
      },
    ];
  }
  passwords = {};
  caldav = [
    {
      id: uid(300),
      name: 'Radicale',
      serverUrl: 'https://agenda.perso.test/dav/',
      username: 'noe',
      intervalMin: 15,
      lastSyncAt: NOW,
      lastError: null,
      calendarCount: 2,
      eventCount: 120,
      reminders: true,
    },
  ];
  carddav = [
    {
      id: uid(400),
      name: 'Contacts perso',
      serverUrl: 'https://contacts.perso.test/dav/',
      username: 'noe',
      lastSyncAt: NOW,
      lastError: null,
      bookCount: 1,
      contactCount: 84,
    },
  ];
}
seed();

/** The mock server's own set of accounts, for tests that need a count. */
export const mailAccountCount = () => mail.length;

/** The accounts added since the last reset, for the first-run flow (which starts with none). */
export const createdMailAccounts = () => mail.filter((m) => created.has(m.id));

const find = (id: string | readonly string[] | undefined) => mail.find((x) => x.id === id);
const norm = (h: string | null | undefined) => (h ?? '').trim().toLowerCase().replace(/\.+$/, '');

type Body = Record<string, unknown>;

export const accountsHandlers: RequestHandler[] = [
  mockRoute(route('accounts.list'), () => mail),
  mockRoute(route('accounts.create'), async ({ request }) => {
    const b = await body<Body>(request);
    accountCalls.push({ route: 'accounts.create', body: b });
    const tpl = fx.accounts[0];
    if (!tpl) throw new Error('no fixture account');
    if (b.protocol === 'jmap' && String(b.jmap_session_url ?? '').includes('introuvable'))
      return fail(400, 'JMAP: no session found for this server');
    const isJmap = b.protocol === 'jmap';
    const acc: MailAccount = {
      ...tpl,
      protocol: isJmap ? 'jmap' : 'imap',
      id: uid(next++),
      name: String(b.name),
      email_address: String(b.email_address),
      sender_name: (b.sender_name as string | null) ?? null,
      imap_host: (b.imap_host as string) ?? null,
      imap_port: Number(b.imap_port ?? 993),
      imap_tls: Number(b.imap_port ?? 993) === 993,
      smtp_host: (b.smtp_host as string) ?? null,
      smtp_port: Number(b.smtp_port ?? 587),
      smtp_tls: (b.smtp_tls as string) ?? 'STARTTLS',
      auth_user: (b.auth_user as string) ?? null,
      last_sync: null,
      sort_order: mail.length,
      aliases: [],
    };
    if (isJmap) Object.assign(acc, { imap_host: null, smtp_host: null });
    passwords[acc.id] = String(b.auth_pass ?? '');
    created.add(acc.id);
    mail = [...mail, acc];
    const { aliases: _a, ...plain } = acc;
    return plain;
  }),
  mockRoute(route('accounts.update'), async ({ params, request }) => {
    const b = await body<Body>(request);
    accountCalls.push({ route: 'accounts.update', id: String(params.id), body: b });
    const acc = find(params.id);
    if (!acc) return fail(404, 'Account not found');
    if ('imap_host' in b && norm(b.imap_host as string) !== norm(acc.imap_host) && !b.auth_pass)
      return fail(400, 'Password required when the server changes', { code: 'password_required_for_host' });
    if (typeof b.auth_pass === 'string' && b.auth_pass) passwords[acc.id] = b.auth_pass;
    const { auth_pass: _p, ...fields } = b;
    Object.assign(acc, fields);
    if (typeof b.imap_port === 'number' || typeof b.imap_port === 'string')
      acc.imap_tls = Number(b.imap_port) === 993;
    mail = mail.map((m) => (m.id === acc.id ? { ...acc } : m));
    const { aliases: _a, ...plain } = acc;
    return plain;
  }),
  mockRoute(route('accounts.delete'), ({ params, request }) => {
    const serverFilters = new URL(request.url).searchParams.get('serverFilters');
    accountCalls.push({ route: 'accounts.delete', id: String(params.id), body: { serverFilters } });
    if (!find(params.id)) return fail(404, 'Account not found');
    mail = mail.filter((m) => m.id !== params.id);
    if (!serverFilters) return { ok: true };
    return { ok: true, serverFilters: filtersStuck.on ? 'failed' : 'off' };
  }),
  // The password "wrong" fails; a host that starts with "slow" never answers in time; any other connects.
  mockRoute(route('accounts.reconnect'), ({ params, request }) => {
    const acc = find(params.id);
    accountCalls.push({
      route: 'accounts.reconnect',
      id: String(params.id),
      body: new URL(request.url).search,
    });
    if (!acc) return fail(404, 'Account not found');
    if (!new URL(request.url).searchParams.get('wait')) return { ok: true };
    if (passwords[acc.id] === 'wrong') {
      acc.sync_error = 'Invalid credentials (Failure)';
      acc.sync_error_code = 'auth_failed';
      acc.sync_status = {
        last_success_at: acc.last_sync,
        last_error_at: new Date().toISOString(),
        last_error_reason: 'auth_refused',
        last_error_message: 'The server refused the login: check the user name and password.',
      };
      return { ok: true, connection: 'failed', code: 'auth_failed', error: 'Invalid credentials (Failure)' };
    }
    if ((acc.imap_host ?? '').startsWith('slow')) return { ok: true, connection: 'connecting' };
    if (
      acc.oauth_provider === 'microsoft' &&
      acc.email_address.startsWith('imap@') &&
      !imapAllowed.has(acc.id)
    ) {
      imapAllowed.add(acc.id);
      return {
        ok: true,
        connection: 'failed',
        code: 'ms_imap_disabled_personal',
        error: 'User is authenticated but not connected.',
      };
    }
    acc.sync_error = null;
    acc.sync_error_code = null;
    acc.last_sync = new Date().toISOString();
    acc.sync_status = {
      last_success_at: acc.last_sync,
      last_error_at: null,
      last_error_reason: null,
      last_error_message: null,
    };
    return { ok: true, connection: 'connected' };
  }),
  // Saves nothing. The password "wrong" is refused by IMAP; a host that starts with "slow" is unreachable; an
  // SMTP host that starts with "badsmtp" refuses the login. A saved account keeps its password and host.
  mockRoute(route('accounts.test'), async ({ request }) => {
    const b = await body<Body>(request);
    accountCalls.push({ route: 'accounts.test', body: b });
    if (b.protocol === 'jmap') {
      const url = String(b.jmap_session_url ?? '');
      const bad = b.auth_pass === 'wrong' || b.jmap_token === 'wrong';
      // An address whose DNS names a server of another domain: nothing is sent to it before the person types it.
      if (!url && String(b.email_address).endsWith('@ailleurs.test'))
        return {
          ok: true,
          protocol: 'jmap',
          jmap: {
            ok: false,
            code: 'connection',
            error:
              "JMAP: the mail server found for this address is jmap.hosteur.test, on another domain, and nothing was sent to it. If it is your provider's, enter https://jmap.hosteur.test/.well-known/jmap as the session URL and try again",
          },
          session_url: 'https://jmap.hosteur.test/.well-known/jmap',
        };
      return {
        ok: true,
        protocol: 'jmap',
        jmap: bad ? { ok: false, code: 'auth_failed', error: 'Unauthorized' } : { ok: true },
        session_url: url.includes('introuvable')
          ? null
          : url || `https://${String(b.email_address).split('@')[1]}/jmap/session`,
      };
    }
    const saved = typeof b.accountId === 'string' ? find(b.accountId) : undefined;
    if (typeof b.accountId === 'string' && !saved) return fail(404, 'Account not found');
    const pass = typeof b.auth_pass === 'string' ? b.auth_pass : saved ? passwords[saved.id] : '';
    const imapHost = String(b.imap_host ?? saved?.imap_host ?? '');
    if (!imapHost) return fail(400, 'imap_host is required');
    const imap = imapHost.startsWith('slow')
      ? { ok: false, code: 'connection', error: 'connect ETIMEDOUT' }
      : imapHost.includes('introuvable')
        ? { ok: false, code: 'connection', error: `getaddrinfo ENOTFOUND ${imapHost}` }
        : imapHost.includes('cert') && b.imap_skip_tls_verify !== true
          ? { ok: false, code: 'connection', error: 'self-signed certificate' }
          : pass === 'wrong'
            ? { ok: false, code: 'auth_failed', error: 'Invalid credentials (Failure)' }
            : { ok: true };
    const smtpHost = (b.smtp_host as string | null | undefined) ?? null;
    const smtp = !smtpHost
      ? null
      : smtpHost.startsWith('badsmtp')
        ? { ok: false, code: 'auth_failed', error: '535 Authentication failed' }
        : { ok: true };
    return { ok: true, imap, smtp };
  }),
  mockRoute(route('accounts.autodiscover'), async ({ request }) => {
    const { email } = await body<{ email: string }>(request);
    accountCalls.push({ route: 'accounts.autodiscover', body: { email } });
    typed = email;
    const domain = email.split('@')[1]?.toLowerCase() ?? '';
    if (!domain) return fail(400, 'A valid email address is required');
    if (domain === 'limite.test') return fail(429, 'Too many lookups, try again in a minute');
    if (domain === 'panne.test') return fail(502, 'Could not look up the settings for this address');
    // `agence.test`: a company's domain at Google.
    if (domain.includes('gmail') || domain === 'agence.test')
      return {
        source: 'ispdb',
        domain,
        imap: { host: 'imap.gmail.com', port: 993, tls: 'SSL' },
        smtp: { host: 'smtp.gmail.com', port: 465, tls: 'SSL' },
        username: email,
        smtpUsername: null,
        oauth: 'google',
        provider: 'google',
        oauthAvailable: oauthOffered.google,
        signIn: oauthOffered.google ? 'redirect' : 'password',
        microsoftAccount: null,
        caldavUrl: null,
      };
    const personal = /outlook|hotmail/.test(domain);
    if (personal || domain === 'entreprise.test') {
      const redirect = !personal && oauthOffered.microsoft;
      return {
        source: 'ispdb',
        domain,
        imap: { host: 'outlook.office365.com', port: 993, tls: 'SSL' },
        smtp: { host: 'smtp.office365.com', port: 587, tls: 'STARTTLS' },
        username: email,
        smtpUsername: null,
        oauth: 'microsoft',
        provider: 'microsoft',
        oauthAvailable: redirect,
        signIn: redirect ? 'redirect' : personal && oauthOffered.code ? 'code' : 'unavailable',
        microsoftAccount: personal ? 'personal' : 'work',
        caldavUrl: null,
      };
    }
    return {
      source: 'autoconfig',
      domain,
      imap: { host: `imap.${domain}`, port: 993, tls: 'SSL' },
      smtp: { host: `smtp.${domain}`, port: 587, tls: 'STARTTLS' },
      username: email,
      smtpUsername: null,
      oauth: null,
      provider: 'imap',
      oauthAvailable: false,
      signIn: 'password',
      microsoftAccount: null,
      caldavUrl: null,
    };
  }),
  mockRoute(route('oauth.deviceStart'), async ({ request }) => {
    const b = await body<{ accountId?: string }>(request);
    accountCalls.push({ route: 'oauth.deviceStart', body: b });
    if (!oauthOffered.code) return fail(409, 'Not available', { code: 'not_configured' });
    const acc = b.accountId ? find(b.accountId) : null;
    if (acc) typed = acc.email_address;
    microsoft = { id: `code-${next++}`, accountId: b.accountId ?? null, checks: 0 };
    return {
      id: microsoft.id,
      userCode: 'KX7PQ2MD',
      verificationUri: 'https://www.microsoft.com/link',
      expiresIn: 900,
      interval: 1,
    };
  }),
  mockRoute(route('oauth.deviceCheck'), ({ params }) => {
    if (!microsoft || params.id !== microsoft.id) return fail(404, 'This code is no longer in use');
    microsoft.checks += 1;
    // `__mockMicrosoftWaits`: the person never answers, for a picture of the wait.
    if (microsoft.checks < 2 || (globalThis as { __mockMicrosoftWaits?: boolean }).__mockMicrosoftWaits)
      return { status: 'pending', retryAfter: 1 };
    if (typed.startsWith('refus@')) return { status: 'failed', error: 'denied' };
    if (typed.startsWith('expire@')) return { status: 'failed', error: 'expired' };
    const again = microsoft.accountId ? find(microsoft.accountId) : undefined;
    if (again) {
      if (typed.startsWith('autre@'))
        return {
          status: 'failed',
          error: 'wrong_account',
          signedInAs: 'paul@hotmail.com',
          expected: again.email_address,
        };
      Object.assign(again, { sync_error: null, sync_error_code: null });
      return { status: 'done', accountId: again.id, email: again.email_address, created: false };
    }
    const tpl = fx.accounts[0];
    if (!tpl) throw new Error('no fixture account');
    // With no address typed first, it is Microsoft that says who signed in.
    const who = typed || 'marie@outlook.com';
    const acc: MailAccount = {
      ...tpl,
      id: uid(next++),
      name: who,
      email_address: who,
      oauth_provider: 'microsoft',
      imap_host: 'outlook.office365.com',
      smtp_host: 'smtp-mail.outlook.com',
      last_sync: null,
      sort_order: mail.length,
      aliases: [],
    };
    created.add(acc.id);
    mail = [...mail, acc];
    return { status: 'done', accountId: acc.id, email: acc.email_address, created: true };
  }),
  mockRoute(route('oauth.deviceCancel'), ({ params }) => {
    accountCalls.push({ route: 'oauth.deviceCancel', id: String(params.id) });
    if (!microsoft || params.id !== microsoft.id) return fail(404, 'This code is no longer in use');
    microsoft = null;
    return { ok: true };
  }),
  // CalDAV/CardDAV discovery after Add account: `cloud.test` has both, `agenda.test` only a calendar,
  // `refuse.test` refuses the password, `srv.test` names a calendar host outside the domain (a suggestion),
  // anything else has none.
  mockRoute(route('dav.discover'), async ({ request }) => {
    const b = await body<{ accountId?: string }>(request);
    accountCalls.push({ route: 'dav.discover', body: b });
    const m = find(b.accountId);
    if (!m) return fail(404, 'Not found');
    const domain = m.email_address.split('@')[1]?.toLowerCase() ?? '';
    const found = (url: string) => ({ serverUrl: url, source: 'well-known' as const, provider: null });
    if (domain === 'cloud.test') {
      return {
        caldav: found('https://cloud.test/remote.php/dav/'),
        carddav: found('https://cloud.test/remote.php/dav/'),
        suggestions: [],
        authFailed: false,
      };
    }
    if (domain === 'agenda.test') {
      return { caldav: found('https://agenda.test/dav/'), carddav: null, suggestions: [], authFailed: false };
    }
    if (domain === 'srv.test') {
      return {
        caldav: null,
        carddav: null,
        suggestions: [
          { kind: 'caldav' as const, serverUrl: 'https://dav.hoster.test/dav/', host: 'dav.hoster.test' },
        ],
        authFailed: false,
      };
    }
    return { caldav: null, carddav: null, suggestions: [], authFailed: domain === 'refuse.test' };
  }),
  mockRoute(
    route('accounts.listAliases'),
    ({ params }) => find(params.id)?.aliases ?? fail(404, 'Account not found'),
  ),
  mockRoute(route('accounts.createAlias'), async ({ params, request }) => {
    const acc = find(params.id);
    if (!acc) return fail(404, 'Account not found');
    const b = await body<{ name: string; email: string; reply_to?: string | null }>(request);
    accountCalls.push({ route: 'accounts.createAlias', id: acc.id, body: b });
    const alias: Alias = {
      id: uid(600 + next++),
      account_id: acc.id,
      name: b.name,
      email: b.email,
      reply_to: b.reply_to ?? null,
      signature: null,
      signature_id: null,
      created_at: NOW,
    };
    acc.aliases = [...acc.aliases, alias];
    return alias;
  }),
  mockRoute(route('accounts.updateAlias'), async ({ params, request }) => {
    const acc = find(params.id);
    const alias = acc?.aliases.find((x) => x.id === params.aliasId);
    if (!acc || !alias) return fail(404, 'Alias not found');
    const b = await body<{ name: string; email: string; reply_to?: string | null }>(request);
    accountCalls.push({ route: 'accounts.updateAlias', id: alias.id, body: b });
    Object.assign(alias, { name: b.name, email: b.email, reply_to: b.reply_to ?? null });
    return alias;
  }),
  mockRoute(route('accounts.deleteAlias'), ({ params }) => {
    const acc = find(params.id);
    if (!acc) return fail(404, 'Account not found');
    accountCalls.push({ route: 'accounts.deleteAlias', id: String(params.aliasId) });
    acc.aliases = acc.aliases.filter((x) => x.id !== params.aliasId);
    return { ok: true };
  }),
  // The apps of the instance itself; the code of the release is not one of them.
  mockRoute(route('integrations.status'), () => ({
    microsoft: {
      configured: oauthOffered.microsoft,
      builtinApp: false,
      builtinAppShipped: false,
      personalAccounts: false,
      personalVia: null,
      workAccounts: false,
      workRedirect: oauthOffered.microsoft,
      personalRedirect: false,
    },
    google: { configured: oauthOffered.google, signIn: oauthOffered.google, envRedirectUri: false },
  })),

  // CalDAV
  mockRoute(route('calendar.listAccounts'), () => caldav),
  mockRoute(route('calendar.listMailAccounts'), () =>
    mail
      .filter((m) => m.enabled !== false)
      .map((m) => ({
        id: m.id,
        email: m.email_address,
        host: m.imap_host ?? '',
        username: m.auth_user ?? '',
        connected: !m.sync_error,
      })),
  ),
  mockRoute(route('calendar.addAccount'), async ({ request }) => {
    const b = await body<{ serverUrl?: string; username?: string; password?: string; name?: string }>(
      request,
    );
    accountCalls.push({ route: 'calendar.addAccount', body: b });
    if (!b.serverUrl || !b.username || !b.password)
      return fail(400, 'Server URL, username, and password are required');
    const acc: Cal = {
      id: uid(310 + next++),
      name: b.name || new URL(b.serverUrl).host,
      serverUrl: b.serverUrl,
      username: b.username,
      intervalMin: 15,
      lastSyncAt: null,
      lastError: null,
      calendarCount: 0,
      eventCount: 0,
      reminders: true,
    };
    caldav = [...caldav, acc];
    return acc;
  }),
  mockRoute(route('calendar.addAccountFromMail'), async ({ request }) => {
    const b = await body<{ accountId: string; serverUrl?: string; confirmPassword?: string }>(request);
    accountCalls.push({ route: 'calendar.addAccountFromMail', body: b });
    const m = find(b.accountId);
    if (!m) return fail(404, 'Account not found');
    // A server outside the domain (the srv.test suggestion) needs the mail password typed again.
    if (b.serverUrl?.startsWith('https://dav.hoster.test/') && b.confirmPassword !== passwords[m.id]) {
      return fail(400, "This is not the mail account's password", { code: 'mail_password_confirm' });
    }
    const acc: Cal = {
      id: uid(320 + next++),
      name: m.email_address,
      serverUrl: b.serverUrl ?? `https://dav.${m.email_address.split('@')[1]}/`,
      username: m.auth_user ?? m.email_address,
      intervalMin: 15,
      lastSyncAt: null,
      lastError: null,
      calendarCount: 0,
      eventCount: 0,
      reminders: true,
    };
    caldav = [...caldav, acc];
    return acc;
  }),
  mockRoute(route('calendar.updateAccount'), async ({ params, request }) => {
    const b = await body<Partial<Cal> & { password?: string }>(request);
    accountCalls.push({ route: 'calendar.updateAccount', id: String(params.id), body: b });
    const acc = caldav.find((x) => x.id === params.id);
    if (!acc) return fail(404, 'Account not found');
    if (b.name) acc.name = b.name;
    if (b.intervalMin) acc.intervalMin = b.intervalMin;
    return acc;
  }),
  mockRoute(route('calendar.syncAccount'), ({ params }) => {
    const acc = caldav.find((x) => x.id === params.id);
    if (!acc) return fail(404, 'Account not found');
    accountCalls.push({ route: 'calendar.syncAccount', id: acc.id });
    acc.lastSyncAt = new Date().toISOString();
    return { ok: true, account: acc };
  }),
  mockRoute(route('calendar.removeAccount'), ({ params }) => {
    accountCalls.push({ route: 'calendar.removeAccount', id: String(params.id) });
    if (!caldav.some((x) => x.id === params.id)) return fail(404, 'Account not found');
    caldav = caldav.filter((x) => x.id !== params.id);
    return { ok: true };
  }),

  // CardDAV
  mockRoute(route('addressBooks.listAccounts'), () => carddav),
  mockRoute(route('addressBooks.addAccount'), async ({ request }) => {
    const b = await body<{
      serverUrl?: string;
      username?: string;
      password?: string;
      name?: string;
      mailAccountId?: string;
    }>(request);
    accountCalls.push({ route: 'addressBooks.addAccount', body: { ...b } });
    if (b.mailAccountId) {
      // The server uses the mail account's stored password; the screen never sends it.
      const m = find(b.mailAccountId);
      if (!m) return fail(404, 'Not found');
      b.username ||= m.auth_user ?? m.email_address;
      b.password = passwords[m.id] ?? 'stored';
    }
    if (!b.serverUrl || !b.username || !b.password)
      return fail(400, 'Server URL, username, and password are required');
    const acc: CarddavAccount = {
      id: uid(410 + next++),
      name: b.name || new URL(b.serverUrl).host,
      serverUrl: b.serverUrl,
      username: b.username,
      lastSyncAt: null,
      lastError: null,
      bookCount: 0,
      contactCount: 0,
    };
    carddav = [...carddav, acc];
    return acc;
  }),
  mockRoute(route('addressBooks.updateAccount'), async ({ params, request }) => {
    const b = await body<{ name?: string }>(request);
    accountCalls.push({ route: 'addressBooks.updateAccount', id: String(params.id), body: b });
    const acc = carddav.find((x) => x.id === params.id);
    if (!acc) return fail(404, 'Account not found');
    if (b.name) acc.name = b.name;
    return acc;
  }),
  mockRoute(route('addressBooks.syncAccount'), ({ params }) => {
    const acc = carddav.find((x) => x.id === params.id);
    if (!acc) return fail(404, 'Account not found');
    accountCalls.push({ route: 'addressBooks.syncAccount', id: acc.id });
    acc.lastSyncAt = new Date().toISOString();
    return { ok: true, account: acc };
  }),
  mockRoute(route('addressBooks.removeAccount'), ({ params }) => {
    accountCalls.push({ route: 'addressBooks.removeAccount', id: String(params.id) });
    if (!carddav.some((x) => x.id === params.id)) return fail(404, 'Account not found');
    carddav = carddav.filter((x) => x.id !== params.id);
    return { ok: true };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetAccountsMocks() {
  seed();
}
