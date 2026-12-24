// One person's page in the administration and the accounts an administrator sets up for them
// (specs/api/admin.md#admin-user-accounts). Every account route runs the handler of the person's own route with
// their id in place of the administrator's: one validation, one SSRF guard, one queue, one cache. What this module
// adds is what makes it safe for someone else to call:
// - only the administrator of the instance, in a browser, with a fresh confirmation for every write;
// - the passwords typed again for any change of server, port, encryption or username (`passwordMissingForChange`);
// - answers cut down to the configuration and the state (no password, no calendar or folder name);
// - every action in the security log; every live event to the person, never to the administrator.
import {
  type AccountRemoved,
  accountsRoutes,
  addressBooksRoutes,
  adminAccountsRoutes,
  calendarRoutes,
  type DavErrorReason,
  davDiscoveryRoutes,
  type RouteContract,
} from '@plimail/contract';
import type { AccountRow } from '../accounts/store.ts';
import { passwordMissingForChange } from '../accounts/validation.ts';
import { logAdminChange } from '../auth/adminAudit.ts';
import { unconfirmedAdmin } from '../auth/adminConfirmation.ts';
import { mfaExempt, setMfaExempt } from '../auth/mfaPolicy.ts';
import { readSetting } from '../auth/settings.ts';
import type { Api, RouteHandler, RouteInput, RouteOptions } from '../route.ts';
import { ADMIN_USER_COLUMNS, adminUser } from './adminUsers.ts';
import { byId, type Ctx, UUID_RE } from './helpers.ts';

const ADMIN: RouteOptions = { guard: 'admin' };
const GONE = { error: 'User not found', code: 'user_gone' } as const;

type Kind = 'mail' | 'calendar' | 'contacts';
type Target = { id: string; username: string };
type Json = Record<string, unknown>;
type Answer = { status: number; ok: boolean; body: Json };

/** Shown and logged addresses: never a user name, a password or a token a URL can hold. */
export function bareUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/** The text of a CalDAV or CardDAV error names calendars and books: only its kind leaves the server. */
export function davReason(error: string): DavErrorReason {
  if (/authentication failed|sign-in method|\(40[13]\b/i.test(error)) return 'auth_refused';
  if (/could not (?:reach|read|be resolved|resolve)|timed out|did not respond|\(5\d\d\b/i.test(error))
    return 'unreachable';
  if (/no (?:calendars?|address ?books?|caldav server|carddav server)\b.*found|\(404\b/i.test(error))
    return 'not_found';
  return 'sync_failed';
}

const DAV_REASON_TEXT: Record<DavErrorReason, string> = {
  auth_refused: 'Authentication failed, check the username and app password',
  unreachable: 'Could not reach the server',
  not_found: 'Nothing found on this server for this account',
  sync_failed: 'The server did not answer as expected',
};

/** An error of adding an account: what was typed is refused in clear, what the server listed is not repeated. */
function addError(body: Json): Json {
  const error = String(body.error ?? '');
  if (typeof body.code === 'string' && body.code !== 'no_caldav') return { error, code: body.code };
  const fromServer = /\b(?:CalDAV|CardDAV)\b|authentication failed|found for this account|:\/\//i.test(error);
  if (!fromServer) return { error };
  const reason = davReason(error);
  return { error: DAV_REASON_TEXT[reason], code: body.code === 'no_caldav' ? 'no_caldav' : reason };
}

const davAccount = (a: Json) => ({
  id: a.id as string,
  name: a.name as string,
  serverUrl: bareUrl(a.serverUrl as string),
  username: a.username as string,
  lastSyncAt: (a.lastSyncAt as string | null) ?? null,
  errorReason: a.lastError ? davReason(String(a.lastError)) : null,
  count: Number(a.calendarCount ?? a.bookCount ?? 0),
});

const mailAccount = (a: Json, row: Pick<AccountRow, 'smtp_auth_pass'> | null | undefined) => ({
  id: a.id,
  name: a.name,
  sender_name: a.sender_name,
  email_address: a.email_address,
  color: a.color,
  protocol: a.protocol,
  imap_host: a.imap_host,
  imap_port: a.imap_port,
  imap_tls: a.imap_tls,
  imap_skip_tls_verify: a.imap_skip_tls_verify,
  smtp_host: a.smtp_host,
  smtp_port: a.smtp_port,
  smtp_tls: a.smtp_tls,
  auth_user: a.auth_user,
  smtp_auth_user: a.smtp_auth_user,
  oauth_provider: a.oauth_provider,
  enabled: a.enabled,
  sync_error_code: a.sync_error_code,
  ...(a.sync_status === undefined ? {} : { sync_status: a.sync_status }),
  verified: a.verified === true,
  verification: a.verification ?? null,
  smtp_own_password: !!row?.smtp_auth_pass,
});

const server = (host: unknown, port: unknown) => (host ? `${host}:${port ?? ''}` : null);
const line = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');
const SERVER_FIELDS = [
  'imap_host',
  'imap_port',
  'imap_skip_tls_verify',
  'smtp_host',
  'smtp_port',
  'smtp_tls',
  'smtp_auth_user',
  'smtp_auth_pass',
] as const;
const SECRETS = new Set(['auth_pass', 'smtp_auth_pass']);

/**
 * `c` as `userId`'s own request: the only thing a handler reads of the caller. The session stays out of reach (it is
 * the administrator's), and nothing is set on the real context, so what a handler does later in the background is
 * the person's too.
 */
export function asUser(c: Ctx, userId: string): Ctx {
  return new Proxy(c, {
    get(target, prop) {
      if (prop === 'get') {
        return (key: string) => {
          if (key === 'userId') return userId;
          if (key === 'session') throw new Error('no session in a request made for another user');
          return target.get(key as never);
        };
      }
      if (prop === 'set')
        return () => {
          throw new Error('read-only context');
        };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function registerAdminAccountRoutes(api: Api): void {
  const R = byId(adminAccountsRoutes);
  const mail = byId(accountsRoutes);
  const cal = byId(calendarRoutes);
  const books = byId(addressBooksRoutes);
  const dav = byId(davDiscoveryRoutes);
  const { deps } = api;
  const { store } = deps.mailAccounts;

  const find = (id: string): Promise<Target | undefined> =>
    deps.db.selectFrom('users').select(['id', 'username']).where('id', '=', id).executeTakeFirst();

  /**
   * What every route here starts with. `write`: a fresh confirmation of the administrator's identity. The answer is
   * the person, or the refusal.
   */
  async function open(c: Ctx, id: string, opts: { write?: boolean } = {}): Promise<Target | Response> {
    // An app signed in with a device token has no confirmation of its own; an API token never gets here.
    if (c.get('session').deviceId) return c.json({ error: 'Only in a browser', code: 'browser_only' }, 403);
    if (!UUID_RE.test(id)) return c.json({ error: 'Invalid id' }, 400);
    const unconfirmed = opts.write ? unconfirmedAdmin(c) : null;
    if (unconfirmed) return unconfirmed;
    return (await find(id)) ?? c.json(GONE, 404);
  }

  /** Runs the person's own route. A person deleted meanwhile is said so, whatever the handler made of it. */
  async function run<const C extends RouteContract>(
    c: Ctx,
    who: Target,
    contract: C,
    input: { params?: unknown; query?: unknown; body?: unknown },
  ): Promise<Answer | Response> {
    let answer: Answer;
    try {
      const handler: RouteHandler<C> = api.handler(contract);
      const res = await handler(asUser(c, who.id), {
        params: undefined,
        query: {},
        body: undefined,
        ...input,
      } as RouteInput<C>);
      answer = { status: res.status, ok: res.ok, body: (await res.json()) as Json };
    } catch (err) {
      if (!(await find(who.id))) return c.json(GONE, 404);
      throw err;
    }
    if (!answer.ok && !(await find(who.id))) return c.json(GONE, 404);
    return answer;
  }

  /** The person's open windows read their accounts again; the administrator's hear nothing. */
  const tell = (who: Target, kind: Kind) => deps.hub.send(who.id, { type: 'accounts_changed', kind });

  const audit = (c: Ctx, type: string, who: Target, detail: string, success = true) =>
    logAdminChange(deps, c, type, who, { detail, success });

  const refusal = (c: Ctx, a: Answer) =>
    c.json(
      { error: String(a.body.error ?? 'Failed'), ...(a.body.code ? { code: String(a.body.code) } : {}) },
      a.status as 400,
    );

  // ── The person ──────────────────────────────────────────────────────────

  api.route(
    R['adminAccounts.getUser'],
    async (c, { params }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const [row, enforcement, exempt] = await Promise.all([
        deps.db.selectFrom('users').select(ADMIN_USER_COLUMNS).where('id', '=', who.id).executeTakeFirst(),
        readSetting(deps.db, 'mfa_enforcement'),
        mfaExempt(deps.db, who.id),
      ]);
      if (!row) return c.json(GONE, 404);
      return c.json({ ...adminUser(row), mfaEnforced: enforcement === 'required', mfaExempt: exempt }, 200);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.setMfa'],
    async (c, { params, body }) => {
      const who = await open(c, params.id, { write: true });
      if (who instanceof Response) return who;
      const done = await setMfaExempt(deps.db, who.id, body.exempt);
      if (done === 'gone') return c.json(GONE, 404);
      if (done === 'active')
        return c.json({ error: 'Their two-factor authentication is on', code: 'mfa_active' }, 409);
      await audit(c, body.exempt ? 'admin_mfa_exempt' : 'admin_mfa_enforce', who, '');
      return c.json({ ok: true as const }, 200);
    },
    ADMIN,
  );

  // ── Mail accounts ───────────────────────────────────────────────────────

  const owned = async (c: Ctx, who: Target, accountId: string): Promise<AccountRow | Response> => {
    const row = UUID_RE.test(accountId) ? await store.find(who.id, accountId) : null;
    return row ?? c.json({ error: 'Account not found' }, 404);
  };

  api.route(
    R['adminAccounts.listMail'],
    async (c, { params }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const a = await run(c, who, mail['accounts.list'], {});
      if (a instanceof Response) return a;
      const rows = new Map((await store.list(who.id)).map((r) => [r.id, r]));
      return c.json(
        (a.body as unknown as Json[]).map((x) => mailAccount(x, rows.get(x.id as string))) as never,
        200,
      );
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.createMail'],
    async (c, { params, body }) => {
      const who = await open(c, params.id, { write: true });
      if (who instanceof Response) return who;
      const a = await run(c, who, mail['accounts.create'], { body });
      if (a instanceof Response) return a;
      const detail = line(
        body.email_address,
        body.protocol === 'jmap' ? 'JMAP' : server(body.imap_host, body.imap_port ?? 993),
        body.protocol !== 'jmap' && server(body.smtp_host, body.smtp_port ?? 587),
      );
      await audit(c, 'admin_mail_add', who, detail, a.ok);
      if (!a.ok) return refusal(c, a);
      tell(who, 'mail');
      return c.json(mailAccount(a.body, await store.find(who.id, a.body.id as string)) as never, 200);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.autodiscover'],
    async (c, { params, body }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const a = await run(c, who, mail['accounts.autodiscover'], { body });
      if (a instanceof Response) return a;
      if (!a.ok) return refusal(c, a);
      // Signing in at Google or Microsoft is the person's own: never offered here.
      const signIn = a.body.provider === 'microsoft' ? 'unavailable' : 'password';
      return c.json({ ...a.body, oauthAvailable: false, signIn } as never, 200);
    },
    ADMIN,
  );

  const passwordNeeded = (c: Ctx, missing: 'imap' | 'smtp') =>
    c.json(
      missing === 'smtp'
        ? {
            error:
              'Type the SMTP password again to change the server, the port, the encryption or the username',
            code: 'smtp_password_required',
          }
        : {
            error: 'Type the password again to change the server, the port, the encryption or the username',
            code: 'password_required',
          },
      400,
    );

  api.route(
    R['adminAccounts.testMail'],
    async (c, { params, body }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      let row: AccountRow | null = null;
      const input: Json = { ...body };
      if (body.accountId) {
        const found = await owned(c, who, body.accountId);
        if (found instanceof Response) return found;
        row = found;
        // The address of a saved account is its own: it is also the username when none is set.
        delete input.email_address;
        if (row.protocol === 'jmap') {
          const typed = body.jmap_session_url?.trim();
          const saved = typed ? await store.jmapSettings(row.id) : null;
          if (typed && typed !== saved?.sessionUrl && !body.auth_pass && !body.jmap_token)
            return passwordNeeded(c, 'imap');
        } else {
          const changes = { ...input };
          // Without an SMTP server only IMAP is tested: nothing of SMTP is sent anywhere.
          if ('smtp_host' in changes && !String(changes.smtp_host ?? '').trim())
            for (const k of ['smtp_host', 'smtp_port', 'smtp_tls', 'smtp_auth_user', 'smtp_auth_pass'])
              delete changes[k];
          const missing = passwordMissingForChange(row, changes);
          if (missing) return passwordNeeded(c, missing);
        }
      }
      const a = await run(c, who, mail['accounts.test'], { body: input });
      if (a instanceof Response) return a;
      const r = a.body as { imap?: { ok: boolean }; smtp?: { ok: boolean } | null; jmap?: { ok: boolean } };
      const detail = line(
        row?.email_address ?? body.email_address,
        server(body.imap_host ?? row?.imap_host, body.imap_port ?? row?.imap_port),
        server(body.smtp_host ?? row?.smtp_host, body.smtp_port ?? row?.smtp_port),
      );
      const worked = a.ok && [r.imap, r.smtp, r.jmap].every((p) => !p || p.ok);
      await audit(c, 'admin_mail_test', who, detail, worked);
      return a.ok ? c.json(a.body as never, 200) : refusal(c, a);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.updateMail'],
    async (c, { params, body }) => {
      const who = await open(c, params.id, { write: true });
      if (who instanceof Response) return who;
      const row = await owned(c, who, params.accountId);
      if (row instanceof Response) return row;
      const input: Json = { ...body };
      // An empty password is a field left alone, not a password to remove.
      if (!input.auth_pass) delete input.auth_pass;
      if (row.oauth_provider || row.protocol === 'jmap') for (const k of SERVER_FIELDS) delete input[k];
      if (row.oauth_provider) {
        // The connection is the person's own sign-in.
        delete input.auth_user;
        delete input.auth_pass;
      }
      if (row.protocol === 'jmap' && !row.auth_user) delete input.auth_user;
      const missing = passwordMissingForChange(row, input);
      if (missing) return passwordNeeded(c, missing);
      const a = await run(c, who, mail['accounts.update'], { params: { id: row.id }, body: input });
      if (a instanceof Response) return a;
      const changed = Object.keys(input).filter(
        (k) => SECRETS.has(k) || String(input[k] ?? '') !== String(row[k as keyof AccountRow] ?? ''),
      );
      const detail = line(
        row.email_address,
        changed.length > 0 && changed.join(', '),
        changed.some((k) => k.startsWith('imap_')) &&
          server(input.imap_host ?? row.imap_host, input.imap_port ?? row.imap_port),
        changed.some((k) => k.startsWith('smtp_')) &&
          server(input.smtp_host ?? row.smtp_host, input.smtp_port ?? row.smtp_port),
      );
      await audit(c, 'admin_mail_update', who, detail, a.ok);
      if (!a.ok) return refusal(c, a);
      tell(who, 'mail');
      return c.json(mailAccount(a.body, await store.find(who.id, row.id)) as never, 200);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.removeMail'],
    async (c, { params, query }) => {
      const who = await open(c, params.id, { write: true });
      if (who instanceof Response) return who;
      const row = await owned(c, who, params.accountId);
      if (row instanceof Response) return row;
      const a = await run(c, who, mail['accounts.delete'], { params: { id: row.id }, query });
      if (a instanceof Response) return a;
      await audit(c, 'admin_mail_delete', who, row.email_address, a.ok);
      if (!a.ok) return refusal(c, a);
      tell(who, 'mail');
      const { serverFilters } = a.body as Pick<AccountRemoved, 'serverFilters'>;
      return c.json({ ok: true as const, ...(serverFilters ? { serverFilters } : {}) }, 200);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.reconnectMail'],
    async (c, { params }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const row = await owned(c, who, params.accountId);
      if (row instanceof Response) return row;
      const a = await run(c, who, mail['accounts.reconnect'], {
        params: { id: row.id },
        query: { wait: '1' },
      });
      if (a instanceof Response) return a;
      const connection = (a.body.connection as 'connected' | 'connecting' | 'failed') ?? 'connecting';
      await audit(c, 'admin_mail_sync', who, row.email_address, a.ok && connection !== 'failed');
      if (!a.ok) return refusal(c, a);
      tell(who, 'mail');
      // The server's own text stays out: only its kind.
      const code = connection === 'failed' ? (await store.find(who.id, row.id))?.sync_error_code : null;
      return c.json({ connection, ...(code ? { code } : {}) }, 200);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.verifyMail'],
    async (c, { params }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const row = await owned(c, who, params.accountId);
      if (row instanceof Response) return row;
      const a = await run(c, who, mail['accounts.sendVerification'], { params: { id: row.id } });
      if (a instanceof Response) return a;
      await audit(c, 'admin_mail_verify', who, row.email_address, a.ok);
      return a.ok ? c.json({ sent: true as const }, 200) : refusal(c, a);
    },
    ADMIN,
  );

  // ── CalDAV and CardDAV ──────────────────────────────────────────────────

  api.route(
    R['adminAccounts.discoverDav'],
    async (c, { params, body }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const row = await owned(c, who, body.accountId);
      if (row instanceof Response) return row;
      const a = await run(c, who, dav['dav.discover'], { body });
      if (a instanceof Response) return a;
      await audit(c, 'admin_dav_search', who, row.email_address, a.ok);
      return a.ok ? c.json(a.body as never, 200) : refusal(c, a);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.mailForCaldav'],
    async (c, { params }) => {
      const who = await open(c, params.id);
      if (who instanceof Response) return who;
      const a = await run(c, who, cal['calendar.listMailAccounts'], {});
      return a instanceof Response ? a : c.json(a.body as never, 200);
    },
    ADMIN,
  );

  api.route(
    R['adminAccounts.addCaldavFromMail'],
    async (c, { params, body }) => {
      const who = await open(c, params.id, { write: true });
      if (who instanceof Response) return who;
      const row = await owned(c, who, body.accountId);
      if (row instanceof Response) return row;
      const a = await run(c, who, cal['calendar.addAccountFromMail'], { body });
      if (a instanceof Response) return a;
      const url = a.ok ? a.body.serverUrl : body.serverUrl;
      await audit(c, 'admin_caldav_add', who, line(row.email_address, bareUrl(String(url ?? ''))), a.ok);
      if (!a.ok) return refusal(c, { ...a, body: addError(a.body) });
      tell(who, 'calendar');
      return c.json(davAccount(a.body), 200);
    },
    ADMIN,
  );

  const kinds = [
    {
      name: 'caldav',
      kind: 'calendar',
      admin: {
        list: R['adminAccounts.listCaldav'],
        add: R['adminAccounts.addCaldav'],
        update: R['adminAccounts.updateCaldav'],
        test: R['adminAccounts.testCaldav'],
        sync: R['adminAccounts.syncCaldav'],
        remove: R['adminAccounts.removeCaldav'],
      },
      own: {
        list: cal['calendar.listAccounts'],
        add: cal['calendar.addAccount'],
        update: cal['calendar.updateAccount'],
        test: cal['calendar.testAccount'],
        sync: cal['calendar.syncAccount'],
        remove: cal['calendar.removeAccount'],
      },
    },
    {
      name: 'carddav',
      kind: 'contacts',
      admin: {
        list: R['adminAccounts.listCarddav'],
        add: R['adminAccounts.addCarddav'],
        update: R['adminAccounts.updateCarddav'],
        test: R['adminAccounts.testCarddav'],
        sync: R['adminAccounts.syncCarddav'],
        remove: R['adminAccounts.removeCarddav'],
      },
      own: {
        list: books['addressBooks.listAccounts'],
        add: books['addressBooks.addAccount'],
        update: books['addressBooks.updateAccount'],
        test: books['addressBooks.testAccount'],
        sync: books['addressBooks.syncAccount'],
        remove: books['addressBooks.removeAccount'],
      },
    },
  ] as const;

  for (const { name, kind, admin, own } of kinds) {
    const listed = async (c: Ctx, who: Target): Promise<Json[] | Response> => {
      const a = await run(c, who, own.list, {});
      return a instanceof Response ? a : (a.body as unknown as Json[]);
    };
    /** The person's account, and what the log says of it. */
    const pick = async (c: Ctx, who: Target, id: string) => {
      const all = await listed(c, who);
      if (all instanceof Response) return all;
      const a = all.find((x) => x.id === id);
      if (!a) return c.json({ error: 'Account not found' }, 404);
      return { id, detail: line(a.username as string, bareUrl(a.serverUrl as string)) };
    };

    api.route(
      admin.list,
      async (c, { params }) => {
        const who = await open(c, params.id);
        if (who instanceof Response) return who;
        const all = await listed(c, who);
        return all instanceof Response ? all : c.json(all.map(davAccount), 200);
      },
      ADMIN,
    );

    api.route(
      admin.add,
      async (c, { params, body }) => {
        const who = await open(c, params.id, { write: true });
        if (who instanceof Response) return who;
        const a = await run(c, who, own.add, { body });
        if (a instanceof Response) return a;
        const detail = line(
          String(a.ok ? a.body.username : (body.username ?? '')),
          bareUrl(body.serverUrl ?? ''),
        );
        await audit(c, `admin_${name}_add`, who, detail, a.ok);
        if (!a.ok) return refusal(c, { ...a, body: addError(a.body) });
        tell(who, kind);
        return c.json(davAccount(a.body), 200);
      },
      ADMIN,
    );

    api.route(
      admin.update,
      async (c, { params, body }) => {
        const who = await open(c, params.id, { write: true });
        if (who instanceof Response) return who;
        const account = await pick(c, who, params.accountId);
        if (account instanceof Response) return account;
        const a = await run(c, who, own.update, { params: { id: account.id }, body });
        if (a instanceof Response) return a;
        const changed = Object.entries(body).flatMap(([k, v]) => (v ? [k] : []));
        await audit(c, `admin_${name}_update`, who, line(account.detail, changed.join(', ')), a.ok);
        if (!a.ok) return refusal(c, a);
        tell(who, kind);
        return c.json(davAccount(a.body), 200);
      },
      ADMIN,
    );

    for (const what of ['test', 'sync'] as const) {
      api.route(
        admin[what],
        async (c: Ctx, { params, body }: { params: { id: string; accountId: string }; body?: unknown }) => {
          const who = await open(c, params.id);
          if (who instanceof Response) return who;
          const account = await pick(c, who, params.accountId);
          if (account instanceof Response) return account;
          const a = await run(c, who, own[what], { params: { id: account.id }, body });
          if (a instanceof Response) return a;
          const ok = a.ok && a.body.ok === true;
          await audit(c, `admin_${name}_${what}`, who, account.detail, ok);
          if (!a.ok) return refusal(c, a);
          if (what === 'sync') tell(who, kind);
          return c.json({ ok, ...(ok ? {} : { reason: davReason(String(a.body.error ?? '')) }) }, 200);
        },
        ADMIN,
      );
    }

    api.route(
      admin.remove,
      async (c, { params }) => {
        const who = await open(c, params.id, { write: true });
        if (who instanceof Response) return who;
        const account = await pick(c, who, params.accountId);
        if (account instanceof Response) return account;
        const a = await run(c, who, own.remove, { params: { id: account.id } });
        if (a instanceof Response) return a;
        await audit(c, `admin_${name}_delete`, who, account.detail, a.ok);
        if (!a.ok) return refusal(c, a);
        tell(who, kind);
        return c.json({ ok: true as const }, 200);
      },
      ADMIN,
    );
  }
}
