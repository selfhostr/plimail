import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asFake, FakeImap, type FakeInbox, serverError } from './fakeImap.ts';
import { ConnectionManager } from './manager.ts';
import { mailboxIdentity, parseSharedConnections, SharedConnections } from './shared.ts';
import type { ConnEvent, ImapCredentials, TickHandler } from './types.ts';

function creds(over: Partial<ImapCredentials> = {}): ImapCredentials {
  return { host: 'imap.example.org', port: 993, secure: true, user: 'hello', pass: 'secret', ...over };
}

type Tick = { accountId: string; reason: string; mode: string; client: ImapFlow };

/**
 * One fake server: a login with its current password works, any other is refused like Dovecot refuses it;
 * `refuse` makes the next logins fail with a connection refusal whatever the password.
 */
function fakeServer() {
  const refusal = (): Error =>
    Object.assign(serverError('Authentication failed.', 'AUTHENTICATIONFAILED'), {
      authenticationFailed: true,
    });
  const server = { accept: new Set(['secret']), refuse: 0, failed: 0, failedAt: [] as number[], refusal };
  const created: FakeImap[] = [];
  const inbox: FakeInbox = { messages: 0, uidNext: 1 };
  const factory = (options: ImapFlowOptions): ImapFlow => {
    let behaviour: 'ok' | Error = 'ok';
    if (server.refuse > 0) {
      server.refuse--;
      behaviour = serverError('Too many simultaneous connections', 'UNAVAILABLE');
    } else if (!options.auth?.accessToken && !server.accept.has(String(options.auth?.pass)))
      behaviour = server.refusal();
    if (behaviour !== 'ok') {
      server.failed++;
      server.failedAt.push(Date.now());
    }
    const c = new FakeImap(options, behaviour, inbox);
    created.push(c);
    return c as unknown as ImapFlow;
  };
  return { server, created, factory };
}

function setup(opts: {
  accounts: Record<string, ImapCredentials | null>;
  share?: boolean;
  tick?: TickHandler;
  tickTimeoutMs?: number;
  reverifyMs?: number;
  maxPersistentPerHost?: number;
}) {
  const f = fakeServer();
  const accounts = opts.accounts;
  const ticks: Tick[] = [];
  const events: ConnEvent[] = [];
  const credentialCalls: string[] = [];
  const tick: TickHandler =
    opts.tick ??
    (async (ctx) => {
      ticks.push(ctx);
    });
  const conn = new SharedConnections({
    credentials: async (id) => {
      credentialCalls.push(id);
      return accounts[id] ?? null;
    },
    tick,
    share: opts.share ?? true,
    reverifyMs: opts.reverifyMs ?? 0,
    ...(opts.tickTimeoutMs ? { timings: { tickTimeoutMs: opts.tickTimeoutMs } } : {}),
    connect: (mailbox) =>
      new ConnectionManager({
        ...mailbox,
        createClient: f.factory,
        lookup: async () => [{ address: '93.184.216.10', family: 4 }],
        timings: { idleProbeMs: 0, ...(opts.tickTimeoutMs ? { tickTimeoutMs: opts.tickTimeoutMs } : {}) },
        ...(opts.maxPersistentPerHost !== undefined
          ? { maxPersistentPerHost: opts.maxPersistentPerHost }
          : {}),
      }),
  });
  conn.on((e) => events.push(e));
  const persistent = () => f.created.filter((c) => c.options.disableAutoIdle === false && !c.closed);
  const logins = () => f.created.length;
  /** Logins that were only a check of the secret: fresh sessions, closed right after. */
  const checks = () => f.created.filter((c) => c.options.disableAutoIdle !== false && c.logoutCalls > 0);
  const of = (accountId: string) => events.filter((e) => e.accountId === accountId);
  return {
    conn,
    f,
    server: f.server,
    accounts,
    ticks,
    events,
    of,
    persistent,
    logins,
    checks,
    credentialCalls,
  };
}

describe('mailboxIdentity', () => {
  it('names a password mailbox by host, port, TLS, login and secret', () => {
    expect(mailboxIdentity(creds())).toBe(mailboxIdentity(creds({ host: 'IMAP.example.org ' })));
    expect(mailboxIdentity(creds())).not.toBe(mailboxIdentity(creds({ pass: 'other' })));
    expect(mailboxIdentity(creds())).not.toBe(mailboxIdentity(creds({ user: 'admin' })));
    expect(mailboxIdentity(creds())).not.toBe(mailboxIdentity(creds({ port: 143, secure: false })));
    expect(mailboxIdentity(creds())).not.toBe(mailboxIdentity(creds({ skipTlsVerify: true })));
  });

  it('ignores the displayed address: only what the server checks at login names the mailbox', () => {
    const owner = creds({ email: 'hello@example.org' });
    expect(mailboxIdentity(creds({ email: 'someone@else.test' }))).toBe(mailboxIdentity(owner));
    expect(mailboxIdentity(creds({ email: 'hello@example.org', pass: 'guess' }))).not.toBe(
      mailboxIdentity(owner),
    );
    expect(mailboxIdentity(creds({ email: 'hello@example.org', user: 'other' }))).not.toBe(
      mailboxIdentity(owner),
    );
  });

  it('never shares OAuth accounts nor accounts without a password', () => {
    expect(mailboxIdentity(creds({ oauthProvider: 'google', pass: undefined, accessToken: 't' }))).toBeNull();
    expect(mailboxIdentity(creds({ accessToken: 't' }))).toBeNull();
    expect(mailboxIdentity(creds({ pass: '' }))).toBeNull();
  });

  it('IMAP_SHARED_CONNECTIONS is on unless turned off', () => {
    expect(parseSharedConnections(undefined)).toBe(true);
    expect(parseSharedConnections('1')).toBe(true);
    for (const off of ['0', 'false', 'OFF', ' no ']) expect(parseSharedConnections(off)).toBe(false);
  });
});

describe('SharedConnections', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('two accounts on one mailbox: one persistent login, one first tick for each, under its own id', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await expect(s.conn.start('a')).resolves.toBe(true);
    await expect(s.conn.start('b')).resolves.toBe(true);
    expect(s.persistent()).toHaveLength(1);
    // the joiner proved its secret with one login of its own, closed at once
    expect(s.logins()).toBe(2);
    expect(s.checks()).toHaveLength(1);
    expect(s.conn.mailboxOf('a')).toMatch(/^mbx:/);
    expect(s.conn.mailboxOf('b')).toBe(s.conn.mailboxOf('a'));
    // b's first tick rides the mailbox's own tick (its guards and wall clock)
    expect(s.ticks.map((t) => [t.accountId, t.reason])).toEqual([
      ['a', 'initial'],
      ['a', 'manual'],
      ['b', 'initial'],
    ]);
    // each account hears it is connected, under its own id only
    expect(s.of('a').filter((e) => e.type === 'account_connected')).toHaveLength(1);
    expect(s.of('b').filter((e) => e.type === 'account_connected')).toHaveLength(1);
    expect(s.conn.health('b')).toMatchObject({ connected: true, mode: 'persistent', idling: true });

    // the next tick runs both accounts' sync on the one session
    s.ticks.length = 0;
    await s.conn.syncNow('a');
    expect(s.ticks.map((t) => [t.accountId, t.reason])).toEqual([
      ['a', 'manual'],
      ['b', 'manual'],
    ]);
    expect(new Set(s.ticks.map((t) => t.client)).size).toBe(1);
    await s.conn.shutdown();
  });

  it('pooled commands of both accounts lease from one pool', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    const first = await s.conn.withClient('a', async (c) => c);
    const second = await s.conn.withClient('b', async (c) => c);
    expect(second).toBe(first);
    expect(s.logins()).toBe(3); // the persistent session, b's login check and one pooled session
    await s.conn.shutdown();
  });

  it('an IDLE push reaches every account of the mailbox, each under its own id, and nobody else', async () => {
    const s = setup({ accounts: { a: creds(), b: creds(), c: creds({ user: 'admin' }) } });
    await s.conn.start('a');
    await s.conn.start('b');
    await s.conn.start('c');
    expect(s.persistent()).toHaveLength(2);
    s.events.length = 0;
    s.ticks.length = 0;
    const session = s.persistent().find((c) => c.options.auth?.user === 'hello');
    session?.announce(3);
    await vi.advanceTimersByTimeAsync(0);
    const hints = s.events.filter((e) => e.type === 'exists_hint');
    expect(hints.map((e) => e.accountId).sort()).toEqual(['a', 'b']);
    expect(s.ticks.map((t) => t.accountId).sort()).toEqual(['a', 'b']);
    expect(s.of('c')).toEqual([]);
    await s.conn.shutdown();
  });

  it('the same displayed address with another secret makes a login of its own and fails alone', async () => {
    const s = setup({
      accounts: {
        owner: creds({ email: 'hello@example.org' }),
        intruder: creds({ email: 'hello@example.org', pass: 'guess' }),
      },
    });
    await s.conn.start('owner');
    await expect(s.conn.start('intruder')).resolves.toBe(false);
    expect(s.conn.mailboxOf('intruder')).not.toBe(s.conn.mailboxOf('owner'));
    expect(s.f.created[1]?.options.auth).toMatchObject({ pass: 'guess' });
    await expect(s.conn.withClient('intruder', async (c) => c)).rejects.toThrow();
    expect(s.of('owner').filter((e) => e.type === 'account_error')).toEqual([]);
    expect(s.conn.health('owner').connected).toBe(true);
    await s.conn.shutdown();
  });

  it('different passwords never share: each logs in on its own', async () => {
    const s = setup({ accounts: { a: creds(), b: creds({ pass: 'wrong' }) } });
    await s.conn.start('a');
    await expect(s.conn.start('b')).resolves.toBe(false);
    expect(s.logins()).toBe(2);
    expect(s.conn.mailboxOf('a')).not.toBe(s.conn.mailboxOf('b'));
    expect(s.of('b').filter((e) => e.type === 'account_error')).toMatchObject([{ code: 'auth_failed' }]);
    expect(s.of('a').some((e) => e.type === 'account_error')).toBe(false);
    await s.conn.shutdown();
  });

  it('OAuth accounts and IMAP_SHARED_CONNECTIONS=0 keep a connection per account, under the account id', async () => {
    const oauth = creds({ oauthProvider: 'google', accessToken: 'tok', pass: undefined });
    const s = setup({ accounts: { a: oauth, b: oauth } });
    await s.conn.start('a');
    await s.conn.start('b');
    expect(s.conn.mailboxOf('a')).toBe('a');
    expect(s.persistent()).toHaveLength(2);
    await s.conn.shutdown();

    const off = setup({ accounts: { a: creds(), b: creds() }, share: false });
    await off.conn.start('a');
    await off.conn.start('b');
    expect(off.conn.mailboxOf('b')).toBe('b');
    expect(off.persistent()).toHaveLength(2);
    await off.conn.shutdown();
  });

  it('stopping one account keeps the session of the other; stopping the last closes it', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    const [session] = s.persistent();
    await s.conn.stop('a');
    expect(session?.closed).toBe(false);
    expect(s.conn.health('b').connected).toBe(true);
    expect(s.conn.health('a').state).toBe('stopped');
    expect(() => s.conn.withClient('a', async () => 1)).toThrow(/not started/);
    s.ticks.length = 0;
    await s.conn.syncNow('b');
    expect(s.ticks.map((t) => t.accountId)).toEqual(['b']);
    await s.conn.stop('b');
    expect(session?.closed).toBe(true);
    await s.conn.shutdown();
  });

  it('a removed account found at a tick leaves the mailbox, the other keeps syncing', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    s.accounts.a = null;
    s.ticks.length = 0;
    await s.conn.syncNow('b');
    expect(s.ticks.map((t) => t.accountId)).toEqual(['b']);
    expect(s.conn.mailboxOf('a')).toBeNull();
    expect(s.persistent()).toHaveLength(1);
    await s.conn.shutdown();
  });

  it('a password change moves the account to a session of its own credentials', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    const shared = s.conn.mailboxOf('a');
    s.server.accept.add('changed');
    s.accounts.b = creds({ pass: 'changed' });
    await s.conn.start('b');
    expect(s.conn.mailboxOf('b')).not.toBe(shared);
    expect(s.conn.mailboxOf('a')).toBe(shared);
    expect(s.persistent()).toHaveLength(2);
    // and back: the same secret again joins the first session, the second one closes
    s.accounts.b = creds();
    await s.conn.start('b');
    expect(s.conn.mailboxOf('b')).toBe(shared);
    expect(s.persistent()).toHaveLength(1);
    await s.conn.shutdown();
  });

  it('a password changed under a running session is noticed at the next tick', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    const shared = s.conn.mailboxOf('a');
    s.server.accept.add('changed');
    s.accounts.b = creds({ pass: 'changed' });
    await s.conn.syncNow('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.conn.mailboxOf('b')).not.toBe(shared);
    expect(s.persistent()).toHaveLength(2);
    await s.conn.shutdown();
  });

  it("one account's own sync failure stays with it and never drops the other's session", async () => {
    let failB = false;
    const ticks: Tick[] = [];
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        ticks.push(ctx);
        if (ctx.accountId === 'b' && failB) throw new Error('relation "messages" is locked');
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    const [session] = s.persistent();
    failB = true;
    s.events.length = 0;
    for (let i = 0; i < 3; i++) await s.conn.syncNow('a');
    expect(session?.closed).toBe(false);
    expect(s.of('a')).toEqual([]);
    expect(s.of('b').filter((e) => e.type === 'warning')).toHaveLength(3);
    expect(s.of('b').filter((e) => e.type === 'account_error')).toHaveLength(1);
    expect(s.conn.health('b')).toMatchObject({ state: 'failed', lastErrorCode: 'connection' });
    expect(s.conn.health('a').state).not.toBe('failed');
    // its next good tick clears it, for it alone
    failB = false;
    s.events.length = 0;
    await s.conn.syncNow('a');
    expect(s.events).toEqual([{ type: 'account_connected', accountId: 'b' }]);
    expect(s.conn.health('b').lastError).toBeNull();
    await s.conn.shutdown();
  });

  it('a broken session is the mailbox failure: the manager drops it and both accounts hear it', async () => {
    let broken = false;
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        if (broken && ctx.accountId === 'a') {
          asFake(ctx.client).drop();
          throw new Error('Connection not available');
        }
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    broken = true;
    s.events.length = 0;
    await s.conn.syncNow('b');
    expect(s.events.filter((e) => e.type === 'disconnected').map((e) => e.accountId)).toEqual(['a', 'b']);
    await s.conn.shutdown();
  });

  it('alone on its mailbox, a failing tick is handled exactly as without sharing', async () => {
    const s = setup({
      accounts: { a: creds() },
      tick: async (ctx) => {
        if (ctx.reason === 'manual') throw new Error('Command failed');
      },
    });
    await s.conn.start('a');
    const [session] = s.persistent();
    // a session that still answers NOOP keeps idling; a wedged one is dropped
    await s.conn.syncNow('a');
    expect(session?.closed).toBe(false);
    if (session) session.noopBehaviour = 'hang';
    const p = s.conn.syncNow('a');
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
    expect(session?.closed).toBe(true);
    await s.conn.shutdown();
  });

  it('a joiner of a mailbox in error is shown that error instead of connected', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    s.server.accept.clear();
    await expect(s.conn.start('a')).resolves.toBe(false);
    const shown = s.conn.health('a').lastError;
    expect(shown).toBeTruthy();
    // the server takes the password again; the mailbox is still in its backoff
    s.server.accept.add('secret');
    // b proves its secret, then waits for the mailbox's next connect: no session of its own
    await expect(s.conn.start('b')).resolves.toBe(false);
    expect(s.conn.mailboxOf('b')).toBe(s.conn.mailboxOf('a'));
    expect(s.persistent()).toHaveLength(0);
    expect(s.of('b')).toMatchObject([{ type: 'account_error', accountId: 'b', error: shown }]);
    expect(s.conn.health('b').lastError).toBe(shown);
    await s.conn.shutdown();
  });

  it('reconnect of one account (stop, forget, start) clears the backoff of its mailbox', async () => {
    const s = setup({ accounts: { a: creds() } });
    await s.conn.start('a');
    await s.conn.stop('a');
    s.events.length = 0;
    s.conn.forgetAccountError('a');
    expect(s.events).toEqual([{ type: 'account_connected', accountId: 'a' }]);
    await expect(s.conn.start('a')).resolves.toBe(true);
    await s.conn.shutdown();
  });
  // ---- review of #49 phase 2: proof of the secret, per-account limits, staleness, error state

  it('a joiner holding a revoked secret proves nothing: it logs in alone, fails alone, never ticks', async () => {
    const s = setup({ accounts: { owner: creds({ pass: 'old' }) } });
    s.server.accept.add('old');
    await s.conn.start('owner');
    await vi.advanceTimersByTimeAsync(1_000); // its pool warmed up
    // the password is changed on the server; the owner's session is still logged in with the old one
    s.server.accept.delete('old');
    s.accounts.mallory = creds({ pass: 'old', email: 'mallory@evil.test' });
    await expect(s.conn.start('mallory')).resolves.toBe(false);
    // its proof was its one failed login: its own session waits for the auth backoff the refusal armed
    expect(s.server.failed).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.server.failed).toBe(1);
    expect(s.conn.mailboxOf('mallory')).toBe('mallory');
    expect(s.ticks.some((t) => t.accountId === 'mallory')).toBe(false);
    expect(s.of('mallory').some((e) => e.type === 'account_connected')).toBe(false);
    expect(s.of('mallory').filter((e) => e.type === 'account_error')).toMatchObject([
      { code: 'auth_failed' },
    ]);
    expect(s.of('owner').some((e) => e.type === 'account_error')).toBe(false);
    await s.conn.shutdown();
  });

  it('a stale secret shared before its revocation: the owner leaving re-checks it and ends the session', async () => {
    const s = setup({ accounts: { owner: creds({ pass: 'old' }), mallory: creds({ pass: 'old' }) } });
    s.server.accept.add('old');
    await s.conn.start('owner');
    await s.conn.start('mallory');
    const [session] = s.persistent();
    expect(s.conn.mailboxOf('mallory')).toBe(s.conn.mailboxOf('owner'));
    // revoked on the server; the owner updates Plimail and moves to a session of the new password
    s.server.accept = new Set(['new']);
    s.accounts.owner = creds({ pass: 'new' });
    await s.conn.start('owner');
    await vi.advanceTimersByTimeAsync(0);
    expect(session?.closed).toBe(true);
    expect(s.persistent()).toHaveLength(1);
    expect(s.persistent()[0]?.options.auth).toMatchObject({ pass: 'new' });
    expect(s.of('mallory').filter((e) => e.type === 'account_error')).toMatchObject([
      { code: 'auth_failed' },
    ]);
    expect(s.conn.health('mallory').connected).toBe(false);
    await s.conn.shutdown();
  });

  it('the periodic check of a shared secret ends the session when the server refuses it', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    const [session] = s.persistent();
    // a refusal for another reason proves nothing
    s.server.refuse = 1;
    await s.conn.reverifyAll();
    expect(session?.closed).toBe(false);
    s.server.accept.clear();
    await s.conn.reverifyAll();
    expect(session?.closed).toBe(true);
    for (const id of ['a', 'b'])
      expect(s.of(id).filter((e) => e.type === 'account_error')).toMatchObject([{ code: 'auth_failed' }]);
    await s.conn.shutdown();
  });

  it('a password changed in the account settings (stop, forget, start) has the old secret checked at once', async () => {
    const s = setup({ accounts: { owner: creds({ pass: 'old' }), other: creds({ pass: 'old' }) } });
    s.server.accept.add('old');
    await s.conn.start('owner');
    await s.conn.start('other');
    const [session] = s.persistent();
    s.server.accept = new Set(['new']);
    s.events.length = 0;
    await s.conn.stop('owner');
    s.accounts.owner = creds({ pass: 'new' });
    s.conn.forgetAccountError('owner');
    await s.conn.start('owner');
    await vi.advanceTimersByTimeAsync(0);
    expect(session?.closed).toBe(true);
    expect(s.conn.health('other').connected).toBe(false);
    expect(s.of('other').some((e) => e.type === 'account_connected')).toBe(false);
    expect(s.of('other').filter((e) => e.type === 'account_error')).toMatchObject([{ code: 'auth_failed' }]);
    expect(s.conn.health('owner').connected).toBe(true);
    await s.conn.shutdown();
  });

  it('a login refused twice in words we do not know ends the shared session', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await s.conn.start('b');
    const [session] = s.persistent();
    s.server.accept.clear();
    s.server.refusal = () =>
      Object.assign(serverError('Password expired', 'EXPIRED'), { authenticationFailed: true });
    await s.conn.reverifyAll();
    expect(session?.closed).toBe(false);
    await s.conn.reverifyAll();
    expect(session?.closed).toBe(true);
    for (const id of ['a', 'b']) expect(s.conn.health(id).connected).toBe(false);
    // and the reconnects wait as for any refused password
    const failed = s.server.failed;
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(s.server.failed).toBe(failed);
    await s.conn.shutdown();
  });

  it('a password refused to a one-off login ends the session of an account alone, with few failed logins', async () => {
    const s = setup({ accounts: { a: creds() } });
    await s.conn.start('a');
    const [session] = s.persistent();
    s.server.accept.clear();
    // the staleness probe's login, every 3 minutes
    for (let i = 0; i < 20; i++) {
      await s.conn.withFreshLogin('a', async () => {}).catch(() => {});
      await vi.advanceTimersByTimeAsync(180_000);
    }
    expect(session?.closed).toBe(true);
    expect(s.conn.health('a').connected).toBe(false);
    expect(s.of('a').filter((e) => e.type === 'account_error')).toMatchObject([{ code: 'auth_failed' }]);
    // an hour: the refusal, its confirmation, then the auth ladder (5, 10, 20 min...)
    expect(s.server.failed).toBeLessThanOrEqual(6);
    await s.conn.shutdown();
  });

  it('one refused login that a second one does not confirm leaves the session alone', async () => {
    const s = setup({ accounts: { a: creds() } });
    await s.conn.start('a');
    const [session] = s.persistent();
    s.server.accept.clear();
    const refused = s.conn.withFreshLogin('a', async () => {}).catch(() => {});
    s.server.accept.add('secret');
    await refused;
    await vi.advanceTimersByTimeAsync(1000);
    expect(session?.closed).toBe(false);
    expect(s.of('a').some((e) => e.type === 'account_error')).toBe(false);
    await s.conn.shutdown();
  });

  it('two slow accounts fit their own budgets: the shared session is not dropped by their sum', async () => {
    let slow = false;
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async () => {
        if (slow) await new Promise((r) => setTimeout(r, 30_000));
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    slow = true;
    s.events.length = 0;
    const p = s.conn.syncNow('a');
    await vi.advanceTimersByTimeAsync(61_000);
    await p;
    expect(s.events.filter((e) => e.type === 'disconnected')).toEqual([]);
    expect(s.persistent()).toHaveLength(1);
    await s.conn.shutdown();
  });

  it("one account overrunning its own budget is its failure: the others' session stays, it is skipped while it runs", async () => {
    let stuck = false;
    const started: string[] = [];
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        started.push(ctx.accountId);
        if (stuck && ctx.accountId === 'b') await new Promise(() => {});
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    const [session] = s.persistent();
    stuck = true;
    started.length = 0;
    s.events.length = 0;
    const p = s.conn.syncNow('a');
    await vi.advanceTimersByTimeAsync(56_000);
    await p;
    expect(session?.closed).toBe(false);
    expect(s.of('a')).toEqual([]);
    expect(s.of('b')).toMatchObject([{ type: 'warning', kind: 'tick_failed' }]);
    // the next tick does not start a second one for b while its first still runs
    started.length = 0;
    await s.conn.syncNow('a');
    expect(started).toEqual(['a']);
    await s.conn.shutdown();
  });

  it('a pool that had no session free, or an SMTP-looking auth text, is a failure of that account only', async () => {
    let fail: Error | null = null;
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        if (fail && ctx.accountId === 'b') throw fail;
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    const [session] = s.persistent();
    s.events.length = 0;
    fail = Object.assign(new Error('Timed out waiting for a pooled IMAP session'), { name: 'TimeoutError' });
    await s.conn.syncNow('a');
    fail = Object.assign(new Error('535 5.7.8 Authentication failed'), {
      responseCode: 535,
      response: '535 5.7.8 Authentication failed',
    });
    await s.conn.syncNow('a');
    expect(session?.closed).toBe(false);
    expect(s.conn.health('a')).toMatchObject({ connected: true, cooldownUntil: null, lastError: null });
    expect(s.of('a')).toEqual([]);
    expect(s.of('b').filter((e) => e.type === 'warning')).toHaveLength(2);
    // the IMAP server refusing the login on the pool is the mailbox's failure
    fail = Object.assign(serverError('Authentication failed.', 'AUTHENTICATIONFAILED'), {
      authenticationFailed: true,
    });
    await s.conn.syncNow('a');
    expect(session?.closed).toBe(true);
    await s.conn.shutdown();
  });

  it("an account's staleness probe does not recycle the shared session while its own sync fails", async () => {
    let failB = false;
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        if (failB && ctx.accountId === 'b') throw new Error('relation "messages" is locked');
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    const { connection } = s.conn.probeState('b');
    expect(connection).not.toBeNull();
    failB = true;
    await s.conn.syncNow('a');
    expect(s.conn.recycleStale('b', connection as object, 1_000)).toBe(false);
    expect(s.persistent()).toHaveLength(1);
    // a sound account seeing missed mail does recycle it: the session is deaf for everyone
    expect(s.conn.recycleStale('a', connection as object, 1_000)).toBe(true);
    await s.conn.shutdown();
  });

  it('per-account health and error state: own lastSyncAt, and a mailbox "connected" never hides an own error', async () => {
    let failB = false;
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        if (failB && ctx.accountId === 'b') throw new Error('relation "messages" is locked');
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
    const bSynced = s.conn.health('b').lastSyncAt;
    expect(bSynced).not.toBeNull();
    failB = true;
    await vi.advanceTimersByTimeAsync(10_000);
    for (let i = 0; i < 3; i++) await s.conn.syncNow('a');
    expect(s.conn.health('b').lastSyncAt).toBe(bSynced);
    expect(s.conn.health('a').lastSyncAt).not.toBe(bSynced);
    expect(s.conn.health('b').state).toBe('failed');
    // a's "reconnect" clears the mailbox's backoff: b's own error is not cleared by it
    s.events.length = 0;
    s.conn.forgetAccountError('a');
    expect(s.events).toEqual([{ type: 'account_connected', accountId: 'a' }]);
    expect(s.conn.health('b').state).toBe('failed');
    await s.conn.shutdown();
  });

  it("a joiner's first tick runs inside the manager's tick: seen as running, counted as the mailbox's sync", async () => {
    const seen: Array<number | null> = [];
    let conn: SharedConnections | null = null;
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        if (ctx.accountId === 'b') seen.push(conn?.probeState('b').syncRunningMs ?? null);
      },
    });
    conn = s.conn;
    await s.conn.start('a');
    await vi.advanceTimersByTimeAsync(5_000);
    const before = s.conn.health('a').lastSyncAt;
    await s.conn.start('b');
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBeNull();
    expect(s.conn.health('a').lastSyncAt).not.toBe(before);
    await s.conn.shutdown();
  });
  // ---- round 2: no login storm after a revocation, inconclusive proofs, proof freshness, poll-only

  it('a revoked shared secret: one check finds it, then at most one failed login per auth backoff, over hours', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() }, reverifyMs: 15 * 60_000 });
    await s.conn.start('a');
    await s.conn.start('b');
    await vi.advanceTimersByTimeAsync(1_000);
    const [session] = s.persistent();
    s.server.accept.clear();
    const from = s.server.failedAt.length;
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    const failed = s.server.failedAt.slice(from);
    expect(session?.closed).toBe(true);
    for (const id of ['a', 'b'])
      expect(s.of(id).some((e) => e.type === 'account_error' && e.code === 'auth_failed')).toBe(true);
    // never two failed logins inside the shortest auth backoff (5 min), and the ladder keeps growing
    for (let i = 1; i < failed.length; i++)
      expect((failed[i] ?? 0) - (failed[i - 1] ?? 0)).toBeGreaterThanOrEqual(5 * 60_000);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.length).toBeLessThanOrEqual(8);
    await s.conn.shutdown();
  });

  it('an inconclusive proof waits attached, never opens a second set, and joins once it holds', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    s.ticks.length = 0;
    // the proof login is refused for the connection limit, not for the password
    s.server.refuse = 1;
    await expect(s.conn.start('b')).resolves.toBe(false);
    expect(s.conn.mailboxOf('b')).toBe(s.conn.mailboxOf('a'));
    expect(s.conn.health('b')).toMatchObject({ connected: false, state: 'reconnecting' });
    // a rejected promise, never a synchronous throw
    await expect(s.conn.withClient('b', async () => 1)).rejects.toThrow(/not connected/);
    await expect(s.conn.withFreshLogin('b', async () => 1)).rejects.toThrow(/not connected/);
    expect(s.conn.probeState('b').connection).toBeNull();
    await s.conn.syncNow('a');
    expect(s.ticks.map((t) => t.accountId)).not.toContain('b');
    expect(s.of('b')).toEqual([]);
    expect(s.persistent()).toHaveLength(1);
    // the retry holds: b rides the one session
    await vi.advanceTimersByTimeAsync(31_000);
    expect(s.conn.health('b').connected).toBe(true);
    expect(s.ticks.filter((t) => t.accountId === 'b').map((t) => t.reason)).toEqual(['initial']);
    expect(s.persistent()).toHaveLength(1);
    expect(s.of('b').some((e) => e.type === 'account_connected')).toBe(true);
    await s.conn.shutdown();
  });

  it('a waiting account left alone: the session nobody proved closes, its own connect is the proof', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    const [first] = s.persistent();
    s.server.refuse = 1;
    await s.conn.start('b');
    await s.conn.stop('a');
    expect(first?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.conn.health('b').connected).toBe(true);
    expect(s.persistent()).toHaveLength(1);
    expect(s.persistent()[0]).not.toBe(first);
    await s.conn.shutdown();
  });

  it('a proof is not kept: an account that left proves its secret again to rejoin', async () => {
    const s = setup({ accounts: { owner: creds(), m: creds() } });
    await s.conn.start('owner');
    await s.conn.start('m');
    await s.conn.stop('m');
    // revoked on the server; the owner has not updated Plimail yet
    s.server.accept.clear();
    s.ticks.length = 0;
    await expect(s.conn.start('m')).resolves.toBe(false);
    expect(s.conn.mailboxOf('m')).toBe('m');
    expect(s.ticks.some((t) => t.accountId === 'm')).toBe(false);
    expect(s.server.failed).toBe(1);
    await s.conn.shutdown();
  });

  it('a poll-only shared mailbox gets no periodic login check: each poll is a fresh login already', async () => {
    const s = setup({
      accounts: { a: creds(), b: creds() },
      maxPersistentPerHost: 0,
      reverifyMs: 15 * 60_000,
    });
    await s.conn.start('a');
    await s.conn.start('b');
    expect(s.conn.health('a').mode).toBe('poll-only');
    const check = vi.spyOn(ConnectionManager.prototype, 'checkLogin');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(check).not.toHaveBeenCalled();
    await s.conn.shutdown();
  });

  it('a healthy shared mailbox: one login check per period, never while in a backoff', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() }, reverifyMs: 15 * 60_000 });
    await s.conn.start('a');
    await s.conn.start('b');
    const check = vi.spyOn(ConnectionManager.prototype, 'checkLogin');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(check).toHaveBeenCalledTimes(4);
    // in a backoff (here: the server refusing connections) nothing is checked
    check.mockClear();
    s.server.accept.clear();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(check).toHaveBeenCalledTimes(1);
    await s.conn.shutdown();
  });
  it('checkLogin honours the backoff a refused password armed: no second login before it ends', async () => {
    const f = fakeServer();
    const m = new ConnectionManager({
      credentials: async () => null,
      createClient: f.factory,
      lookup: async () => [{ address: '93.184.216.10', family: 4 }],
      timings: { idleProbeMs: 0 },
    });
    const events: ConnEvent[] = [];
    m.on((e) => events.push(e));
    await expect(m.checkLogin('x', creds({ pass: 'wrong' }), { recordAuth: true })).rejects.toThrow();
    expect(events).toMatchObject([{ type: 'account_error', accountId: 'x', code: 'auth_failed' }]);
    await expect(m.checkLogin('x', creds({ pass: 'wrong' }))).rejects.toMatchObject({
      providerRefusing: true,
    });
    expect(f.server.failed).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    await expect(m.checkLogin('x', creds({ pass: 'wrong' }))).rejects.toThrow();
    expect(f.server.failed).toBe(2);
    await m.shutdown();
  });
  // ---- round 3: a waiting account shows why, and never gets a session it did not open

  it('an account whose proof stays inconclusive shows an error after the 4th retry, cleared when it passes', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    await vi.advanceTimersByTimeAsync(1_000);
    // the server refuses every new login (its per-user limit); a's session goes on
    s.server.refuse = 1_000;
    await s.conn.start('b');
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    expect(s.of('b')).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    const errors = s.of('b').filter((e) => e.type === 'account_error');
    expect(errors).toMatchObject([{ code: 'connection' }]);
    expect(errors[0]?.type === 'account_error' && errors[0].error).toMatch(
      /could not check the credentials with the server: .*Too many simultaneous connections/,
    );
    expect(s.conn.health('b')).toMatchObject({
      connected: false,
      state: 'failed',
      lastErrorCode: 'connection',
    });
    expect(s.conn.health('a')).toMatchObject({ connected: true, lastError: null });
    // once only, not at every retry
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(s.of('b').filter((e) => e.type === 'account_error')).toHaveLength(1);
    // the server takes logins again: the proof passes, b says so and joins the one session
    s.server.refuse = 0;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(s.of('b').filter((e) => e.type === 'account_connected').length).toBeGreaterThanOrEqual(1);
    expect(s.conn.health('b')).toMatchObject({ connected: true, lastError: null });
    expect(s.persistent()).toHaveLength(1);
    await s.conn.shutdown();
  });

  it('a waiting account never rides a session nobody proved: a still-open one is closed first', async () => {
    const s = setup({ accounts: { a: creds(), b: creds() } });
    await s.conn.start('a');
    const [old] = s.persistent();
    s.server.refuse = 1;
    await s.conn.start('b');
    // a's proof lapses as well (the state the retry must never trust): nobody proven, session still open
    const internals = s.conn as unknown as { members: Map<string, { pending: boolean }> };
    const a = internals.members.get('a');
    if (a) a.pending = true;
    s.ticks.length = 0;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(old?.closed).toBe(true);
    const ticksB = s.ticks.filter((t) => t.accountId === 'b');
    expect(ticksB.length).toBeGreaterThan(0);
    expect(ticksB.every((t) => t.client !== (old as unknown as ImapFlow))).toBe(true);
    await s.conn.shutdown();
  });
});
