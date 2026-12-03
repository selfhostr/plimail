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
  const server = { accept: new Set(['secret']), refuse: 0 };
  const created: FakeImap[] = [];
  const inbox: FakeInbox = { messages: 0, uidNext: 1 };
  const factory = (options: ImapFlowOptions): ImapFlow => {
    let behaviour: 'ok' | Error = 'ok';
    if (server.refuse > 0) {
      server.refuse--;
      behaviour = serverError('Too many simultaneous connections', 'UNAVAILABLE');
    } else if (!options.auth?.accessToken && !server.accept.has(String(options.auth?.pass)))
      behaviour = Object.assign(serverError('Authentication failed.', 'AUTHENTICATIONFAILED'), {
        authenticationFailed: true,
      });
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
    reverifyMs: 0,
    ...(opts.tickTimeoutMs ? { timings: { tickTimeoutMs: opts.tickTimeoutMs } } : {}),
    connect: (mailbox) =>
      new ConnectionManager({
        ...mailbox,
        createClient: f.factory,
        lookup: async () => [{ address: '93.184.216.10', family: 4 }],
        timings: { idleProbeMs: 0, ...(opts.tickTimeoutMs ? { tickTimeoutMs: opts.tickTimeoutMs } : {}) },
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
    await s.conn.syncNow('a');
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
    // the password is changed on the server; the owner's session is still logged in with the old one
    s.server.accept.delete('old');
    s.accounts.mallory = creds({ pass: 'old', email: 'mallory@evil.test' });
    await expect(s.conn.start('mallory')).resolves.toBe(false);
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
});
