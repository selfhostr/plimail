import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asFake, type ConnectBehaviour, fakeFactory, serverError } from './fakeImap.ts';
import { ConnectionManager } from './manager.ts';
import { mailboxIdentity, parseSharedConnections, SharedConnections } from './shared.ts';
import type { ConnEvent, ImapCredentials, TickHandler } from './types.ts';

function creds(over: Partial<ImapCredentials> = {}): ImapCredentials {
  return { host: 'imap.example.org', port: 993, secure: true, user: 'hello', pass: 'secret', ...over };
}

type Tick = { accountId: string; reason: string; mode: string; client: ImapFlow };

function setup(opts: {
  accounts: Record<string, ImapCredentials | null>;
  share?: boolean;
  tick?: TickHandler;
  plan?: ConnectBehaviour[];
}) {
  const f = fakeFactory(opts.plan ?? []);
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
    initialSyncTimeoutMs: 60_000,
    connect: (mailbox) =>
      new ConnectionManager({
        ...mailbox,
        createClient: f.factory,
        lookup: async () => [{ address: '93.184.216.10', family: 4 }],
        timings: { idleProbeMs: 0 },
      }),
  });
  conn.on((e) => events.push(e));
  const persistent = () => f.created.filter((c) => c.options.disableAutoIdle === false && !c.closed);
  const logins = () => f.created.length;
  const of = (accountId: string) => events.filter((e) => e.accountId === accountId);
  return { conn, f, accounts, ticks, events, of, persistent, logins, credentialCalls };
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
    expect(s.logins()).toBe(1);
    expect(s.conn.mailboxOf('a')).toMatch(/^mbx:/);
    expect(s.conn.mailboxOf('b')).toBe(s.conn.mailboxOf('a'));
    expect(s.ticks.map((t) => [t.accountId, t.reason])).toEqual([
      ['a', 'initial'],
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
    expect(s.logins()).toBe(2); // the persistent session and one pooled one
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
    const auth = serverError('Authentication failed.', 'AUTHENTICATIONFAILED');
    const s = setup({
      accounts: {
        owner: creds({ email: 'hello@example.org' }),
        intruder: creds({ email: 'hello@example.org', pass: 'guess' }),
      },
      plan: ['ok', auth],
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
    await s.conn.start('b');
    expect(s.persistent()).toHaveLength(2);
    expect(s.conn.mailboxOf('a')).not.toBe(s.conn.mailboxOf('b'));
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
    const s = setup({
      accounts: { a: creds(), b: creds() },
      tick: async (ctx) => {
        if (ctx.reason === 'manual' && ctx.accountId === 'a') {
          asFake(ctx.client).drop();
          throw new Error('Connection not available');
        }
      },
    });
    await s.conn.start('a');
    await s.conn.start('b');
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
    const auth = serverError('Authentication failed.', 'AUTHENTICATIONFAILED');
    const s = setup({ accounts: { a: creds(), b: creds() }, plan: [auth] });
    await expect(s.conn.start('a')).resolves.toBe(false);
    const shown = s.conn.health('a').lastError;
    expect(shown).toBeTruthy();
    // the mailbox is in backoff: b makes no login of its own and waits for the next connect
    await expect(s.conn.start('b')).resolves.toBe(false);
    expect(s.logins()).toBe(1);
    expect(s.of('b')).toEqual([{ type: 'account_error', accountId: 'b', error: shown, code: 'auth_failed' }]);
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
});
