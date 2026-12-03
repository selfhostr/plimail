// One set of IMAP connections per real mailbox (#49, phase 2). Two Plimail accounts, often of two users,
// that point at the same mailbox with the same credentials share the persistent IDLE session, the command
// pool and the per-host budget of the connection manager underneath. Everything else stays per Plimail
// account: every sync tick runs once per attached account and writes that account's own rows, and every
// event goes out under that account's id, so it reaches its owner only.
//
// Riding a session is never free: an account proves its secret to the server with a login of its own
// before it joins a session other accounts opened, and the secret of a shared session is checked again
// with a fresh login from time to time, so a password changed on the server ends the session for all.
import { createHmac, randomBytes } from 'node:crypto';
import { type Logger, scrubEmails } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { defaultTimings } from './constants.ts';
import { extractImapError, failureClass } from './errors.ts';
import type { ConnectionManager, ConnectionManagerOptions } from './manager.ts';
import { withTimeout } from './pool.ts';
import type {
  ConnEvent,
  ConnHealth,
  CredentialsProvider,
  ImapCredentials,
  TickHandler,
  TickReason,
} from './types.ts';

/** What the sharing layer drives: the connection manager, keyed by mailbox instead of by account. */
export type MailboxConnections = Pick<
  ConnectionManager,
  | 'start'
  | 'stop'
  | 'shutdown'
  | 'withClient'
  | 'withFreshLogin'
  | 'health'
  | 'on'
  | 'forgetAccountError'
  | 'joinableConnect'
  | 'probeState'
  | 'recycleStale'
  | 'syncNow'
  | 'checkLogin'
>;

type Budget = NonNullable<ConnectionManagerOptions['tickBudget']>;

export type SharedConnectionsOptions = {
  /** Credentials of one Plimail account (the engine's provider). */
  credentials: CredentialsProvider;
  /** The sync tick of one Plimail account (the engine's). */
  tick: TickHandler;
  /** Builds the connection manager around the mailbox-level provider, tick and tick budget this layer hands it. */
  connect: (opts: {
    credentials: CredentialsProvider;
    tick: TickHandler;
    tickBudget: Budget;
  }) => MailboxConnections;
  /** IMAP_SHARED_CONNECTIONS. Off: every account keeps connections of its own, as before. Default on. */
  share?: boolean;
  /** The manager's tick wall clocks: each account of a shared mailbox gets one of its own inside the tick. */
  timings?: Partial<
    Pick<typeof defaultTimings, 'tickTimeoutMs' | 'initialSyncTimeoutMs' | 'pollTickTimeoutMs'>
  >;
  /** Own sync failures in a row of one account of a shared mailbox before they show as its error. */
  memberFailAfter?: number;
  /** How often the secret of a shared session is checked again with a fresh login. 0: never. */
  reverifyMs?: number;
  logger?: Logger;
};

/** Whether IMAP_SHARED_CONNECTIONS leaves sharing on: anything but `0`, `false`, `off` or `no`. */
export function parseSharedConnections(raw: string | undefined): boolean {
  const v = raw?.trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off' || v === 'no');
}

/**
 * The identity of a real mailbox, or null when the account must keep connections of its own. It is made
 * of what the server checks at login, never of the account's displayed address (`email`), which nobody
 * verifies. Only password logins share, and only with the very same secret: an account whose password
 * differs (wrong, older, newer) never rides on the session another account's password opened. OAuth
 * accounts never share: each holds a token of its own that can be revoked on its own.
 */
export function mailboxIdentity(creds: ImapCredentials): string | null {
  if (creds.oauthProvider || creds.accessToken || typeof creds.pass !== 'string' || creds.pass === '')
    return null;
  return JSON.stringify([
    creds.host.trim().toLowerCase(),
    creds.port,
    creds.secure,
    creds.user,
    creds.pass,
    creds.skipTlsVerify === true,
  ]);
}

type Group = {
  /** The connection manager's id for this mailbox: `mbx:<digest>`, or the account id when not shared. */
  id: string;
  key: string;
  members: Set<string>;
  /** Fan-out ticks iterating the members right now: an account attached meanwhile is picked up by them. */
  fanning: number;
  /** Has had more than one account: its secret is checked again from time to time. */
  shared: boolean;
  verifying: Promise<void> | null;
};

type Member = {
  accountId: string;
  group: Group;
  /** The mailbox key its credentials name (the group's own key, unless its proof failed and it is alone). */
  identity: string;
  /** Its first tick (folder list, full STATUS pass, first INBOX sync) has not run yet. */
  needsInitial: boolean;
  /** Ticks started for it: tells whether a tick took it. */
  tried: number;
  /** Its previous tick overran its own budget and still runs: the next ticks skip it until it ends. */
  running: Promise<void> | null;
  /** Its own sync failed this many ticks in a row while the shared session was fine. */
  ownFailures: number;
  /** Shown as its error once ownFailures reached memberFailAfter; cleared by its next good tick. */
  ownError: string | null;
  lastOkAt: number | null;
  attachedAt: number;
};

const DEFAULT_MEMBER_FAIL_AFTER = 3;
const DEFAULT_REVERIFY_MS = 15 * 60_000;
/** A join that found the mailbox's tick ending without it tries again this often, then waits for the next tick. */
const JOIN_RETRY_MS = 100;
const JOIN_ATTEMPTS = 3;

/**
 * Wraps the connection manager so that it runs one connection set per real mailbox. To the engine it looks
 * like the manager itself (the same methods, by Plimail account id).
 */
export class SharedConnections {
  private readonly inner: MailboxConnections;
  private readonly credentials: CredentialsProvider;
  private readonly tick: TickHandler;
  private readonly share: boolean;
  private readonly t: Pick<
    typeof defaultTimings,
    'tickTimeoutMs' | 'initialSyncTimeoutMs' | 'pollTickTimeoutMs'
  >;
  private readonly memberFailAfter: number;
  private readonly reverifyMs: number;
  private readonly log: Logger | undefined;
  /** Keys the mailbox digests: never derivable from a log line, and never the same in two processes. */
  private readonly secret = randomBytes(32);
  private readonly groups = new Map<string, Group>();
  private readonly members = new Map<string, Member>();
  /** The mailbox key each account proved with a login of its own, in this process. */
  private readonly proved = new Map<string, string>();
  /** The mailbox an account left last, so a "reconnect" (stop, forget, start) clears that mailbox's backoff. */
  private readonly lastGroup = new Map<string, string>();
  private readonly listeners = new Set<(e: ConnEvent) => void>();
  private reverifyTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: SharedConnectionsOptions) {
    this.credentials = opts.credentials;
    this.tick = opts.tick;
    this.share = opts.share ?? true;
    this.t = {
      tickTimeoutMs: opts.timings?.tickTimeoutMs ?? defaultTimings.tickTimeoutMs,
      initialSyncTimeoutMs: opts.timings?.initialSyncTimeoutMs ?? defaultTimings.initialSyncTimeoutMs,
      pollTickTimeoutMs: opts.timings?.pollTickTimeoutMs ?? defaultTimings.pollTickTimeoutMs,
    };
    this.memberFailAfter = opts.memberFailAfter ?? DEFAULT_MEMBER_FAIL_AFTER;
    this.reverifyMs = opts.reverifyMs ?? DEFAULT_REVERIFY_MS;
    this.log = opts.logger;
    this.inner = opts.connect({
      credentials: this.groupCredentials,
      tick: this.groupTick,
      tickBudget: this.tickBudget,
    });
    this.inner.on((e) => this.fanOut(e));
  }

  on(listener: (e: ConnEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Attaches the account to its mailbox and connects the mailbox when it is not yet. An account that joins
   * a mailbox other accounts hold proves its secret with a login of its own first, then gets a first tick
   * of its own on the mailbox's session.
   */
  async start(accountId: string): Promise<boolean> {
    this.ensureReverifyTimer();
    const creds = await this.credentials(accountId);
    if (!creds) {
      await this.stop(accountId);
      return false;
    }
    const group = await this.attach(accountId, creds);
    const ok = await this.inner.start(group.id);
    const m = this.members.get(accountId);
    if (!m || m.group !== group) return false;
    // alone, the mailbox's connect was its own (and said how it went)
    if (!m.needsInitial || group.members.size <= 1) return ok;
    // the mailbox was connected already: its connect's first tick did not include this account
    return this.joinLive(m);
  }

  async stop(accountId: string): Promise<void> {
    const m = this.members.get(accountId);
    if (!m) return;
    await this.detach(m, true);
  }

  async shutdown(): Promise<void> {
    if (this.reverifyTimer) clearInterval(this.reverifyTimer);
    this.reverifyTimer = null;
    this.members.clear();
    this.groups.clear();
    await this.inner.shutdown();
  }

  readonly withClient: MailboxConnections['withClient'] = (accountId, fn, opts) =>
    this.inner.withClient(this.mailbox(accountId), fn, opts);

  readonly withFreshLogin: MailboxConnections['withFreshLogin'] = (accountId, fn, opts) =>
    this.inner.withFreshLogin(this.mailbox(accountId), fn, opts);

  /**
   * The mailbox's health, with what is the account's own on a shared mailbox: its last good sync, and its
   * error when its own sync keeps failing on a healthy session.
   */
  health(accountId: string): ConnHealth {
    const h = this.inner.health(this.mailbox(accountId));
    const m = this.members.get(accountId);
    if (!m || m.group.members.size <= 1) return h;
    const out: ConnHealth = {
      ...h,
      lastSyncAt: m.lastOkAt === null ? null : new Date(m.lastOkAt).toISOString(),
      lastSyncAgeMs: Date.now() - (m.lastOkAt ?? m.attachedAt),
    };
    if (!m.ownError || h.lastError) return out;
    return {
      ...out,
      state: 'failed',
      problem: `error: ${m.ownError}`,
      lastError: m.ownError,
      lastErrorCode: 'connection',
    };
  }

  syncNow(accountId: string): Promise<void> {
    return this.inner.syncNow(this.mailbox(accountId));
  }

  joinableConnect(accountId: string): Promise<boolean> | null {
    return this.inner.joinableConnect(this.mailbox(accountId));
  }

  probeState(accountId: string): ReturnType<MailboxConnections['probeState']> {
    return this.inner.probeState(this.mailbox(accountId));
  }

  /**
   * The staleness probe of one account found mail missing. On a shared mailbox that proves the session deaf
   * only when that account's own sync is sound: an account whose ticks fail, overrun or have not run yet
   * misses mail on its own, and must not tear the others' session down.
   */
  recycleStale(accountId: string, connection: object, tickAfterMs: number): boolean {
    const m = this.members.get(accountId);
    if (m && m.group.members.size > 1 && (m.ownFailures > 0 || m.running !== null || m.needsInitial)) {
      this.log?.debug(
        { accountId, mailbox: m.group.id },
        'staleness of one account of a shared mailbox: session kept',
      );
      return false;
    }
    return this.inner.recycleStale(this.mailbox(accountId), connection, tickAfterMs);
  }

  /**
   * The user asked to reconnect, or fixed the credentials: clears the backoff and the shown error of the
   * mailbox the account is on (or was on last). Its other accounts get the retry too: their credentials
   * are the same, so the retry is as good for them.
   */
  forgetAccountError(accountId: string): void {
    const m = this.members.get(accountId);
    if (m) {
      m.ownFailures = 0;
      m.ownError = null;
      this.inner.forgetAccountError(m.group.id);
      return;
    }
    const last = this.lastGroup.get(accountId);
    this.lastGroup.delete(accountId);
    if (last) this.inner.forgetAccountError(last);
    this.emit({ type: 'account_connected', accountId });
  }

  /** The connection manager's id of the account's mailbox (tests, logs); null when not started. */
  mailboxOf(accountId: string): string | null {
    return this.members.get(accountId)?.group.id ?? null;
  }

  /** Checks the secret of every shared session again with a fresh login now (the timer's job; tests). */
  async reverifyAll(): Promise<void> {
    await Promise.all(
      [...this.groups.values()].filter((g) => g.shared && g.members.size > 0).map((g) => this.reverify(g)),
    );
  }

  // ---- internals

  /** The manager's id for the account: its mailbox's, or its own when not started (the manager then says so). */
  private mailbox(accountId: string): string {
    return this.members.get(accountId)?.group.id ?? accountId;
  }

  private own(accountId: string): { id: string; key: string } {
    return { id: accountId, key: `account:${accountId}` };
  }

  private identify(
    accountId: string,
    creds: ImapCredentials,
  ): { id: string; key: string; shareable: boolean } {
    const identity = this.share ? mailboxIdentity(creds) : null;
    if (identity === null) return { ...this.own(accountId), shareable: false };
    // the whole digest: two different secrets can never land on one id
    const digest = createHmac('sha256', this.secret).update(identity).digest('hex');
    return { id: `mbx:${digest}`, key: `mailbox:${digest}`, shareable: true };
  }

  /**
   * Puts the account on the mailbox its credentials name, leaving the one it was on when they changed.
   * Joining a mailbox other accounts hold takes a login of its own first: a secret the server refuses (or a
   * login that cannot be made) leaves it on a session of its own, where it fails, or works, alone.
   */
  private async attach(accountId: string, creds: ImapCredentials): Promise<Group> {
    const ident = this.identify(accountId, creds);
    const current = this.members.get(accountId);
    if (current?.identity === ident.key) return current.group;
    if (current) {
      this.log?.info({ accountId, from: current.group.id }, 'account credentials changed: new mailbox');
      await this.detach(current, true, true);
    }
    let target: { id: string; key: string } = ident;
    const held = this.groups.get(ident.id);
    if (ident.shareable && held && held.members.size > 0 && this.proved.get(accountId) !== ident.key) {
      if (await this.prove(accountId, creds)) this.proved.set(accountId, ident.key);
      else target = this.own(accountId);
      // a start that ran meanwhile attached it already
      const raced = this.members.get(accountId);
      if (raced) return raced.group;
    }
    let group = this.groups.get(target.id);
    if (!group) {
      group = {
        id: target.id,
        key: target.key,
        members: new Set(),
        fanning: 0,
        shared: false,
        verifying: null,
      };
      this.groups.set(target.id, group);
    }
    group.members.add(accountId);
    if (group.members.size > 1) group.shared = true;
    this.lastGroup.delete(accountId);
    this.members.set(accountId, {
      accountId,
      group,
      identity: ident.key,
      needsInitial: true,
      tried: 0,
      running: null,
      ownFailures: 0,
      ownError: null,
      lastOkAt: null,
      attachedAt: Date.now(),
    });
    if (group.members.size > 1)
      this.log?.info(
        { accountId, mailbox: group.id, accounts: group.members.size },
        'account shares the IMAP connections of its mailbox',
      );
    return group;
  }

  /** One login with the account's own credentials, closed at once. */
  private async prove(accountId: string, creds: ImapCredentials): Promise<boolean> {
    try {
      await this.inner.checkLogin(accountId, creds);
      return true;
    } catch (err) {
      this.log?.warn(
        { accountId, err: scrubEmails(extractImapError(err)) },
        'account login check failed: it gets IMAP connections of its own',
      );
      return false;
    }
  }

  /**
   * Takes the account off its mailbox; the last one off stops the mailbox's connections (`stopInner`). One
   * that leaves because its credentials changed is a hint the old secret was revoked: the others' session
   * is checked again at once.
   */
  private async detach(m: Member, stopInner: boolean, rekeyed = false): Promise<void> {
    const g = m.group;
    if (this.members.get(m.accountId) === m) this.members.delete(m.accountId);
    g.members.delete(m.accountId);
    this.lastGroup.set(m.accountId, g.id);
    if (g.members.size > 0) {
      if (rekeyed && g.shared) void this.reverify(g);
      return;
    }
    if (this.groups.get(g.id) !== g) return;
    this.groups.delete(g.id);
    if (stopInner) await this.inner.stop(g.id);
  }

  /**
   * The joiner's first tick, through the manager's own tick (its guards, wall clock, cooldown and health
   * bookkeeping): the next fan-out runs it as `initial`. A tick iterating the members right now takes it.
   */
  private async joinLive(m: Member): Promise<boolean> {
    for (let attempt = 0; attempt < JOIN_ATTEMPTS; attempt++) {
      if (this.members.get(m.accountId) !== m) return false;
      if (!m.needsInitial) break;
      const g = m.group;
      if (g.fanning > 0) return true;
      const h = this.inner.health(g.id);
      if (!h.connected) {
        // the next connect's first tick includes it; until then it shows the mailbox's error, if any
        if (h.lastError) this.announce(m);
        return false;
      }
      const before = m.tried;
      await this.inner.syncNow(g.id);
      // taken (it may have failed: the next tick runs its first tick again)
      if (m.tried !== before) break;
      // the mailbox's tick was ending without it: once it has, try again
      await new Promise((r) => setTimeout(r, JOIN_RETRY_MS));
    }
    return this.members.get(m.accountId) === m && !m.needsInitial;
  }

  /**
   * Tells the account how its mailbox is, once its first tick on a session that was already announced ran:
   * the mailbox's shown error, or connected (which also clears an error the database still holds for it).
   */
  private announce(m: Member): void {
    const { accountId } = m;
    const h = this.inner.health(m.group.id);
    if (h.lastError)
      this.emit({
        type: 'account_error',
        accountId,
        error: h.lastError,
        code: h.lastErrorCode ?? 'connection',
      });
    else if (!m.ownError) this.emit({ type: 'account_connected', accountId });
  }

  /**
   * The secret of a shared session, checked with a fresh login. The server refusing it (the password was
   * changed there) ends the session for every account on it, which then reconnects and shows the refusal
   * like any account with a wrong password would. A login that fails for another reason proves nothing.
   */
  private reverify(g: Group): Promise<void> {
    if (g.verifying) return g.verifying;
    g.verifying = (async () => {
      const creds = await this.groupCredentials(g.id).catch(() => null);
      if (!creds || this.groups.get(g.id) !== g || g.members.size === 0) return;
      try {
        await this.inner.checkLogin(g.id, creds);
        return;
      } catch (err) {
        const text = extractImapError(err);
        if (failureClass(text) !== 'auth') {
          this.log?.debug(
            { mailbox: g.id, err: scrubEmails(text) },
            'shared mailbox login check inconclusive',
          );
          return;
        }
        this.log?.warn(
          { mailbox: g.id, accounts: g.members.size, err: scrubEmails(text) },
          'the server refused the credentials of a shared mailbox: its session is closed',
        );
      }
      for (const accountId of g.members) this.proved.delete(accountId);
      await this.inner.stop(g.id);
      if (this.groups.get(g.id) === g && g.members.size > 0) await this.inner.start(g.id).catch(() => false);
    })().finally(() => {
      g.verifying = null;
    });
    return g.verifying;
  }

  private ensureReverifyTimer(): void {
    if (this.reverifyTimer || this.reverifyMs <= 0) return;
    this.reverifyTimer = setInterval(() => void this.reverifyAll(), this.reverifyMs);
    this.reverifyTimer.unref?.();
  }

  /** The manager reads the credentials of a mailbox: those of its accounts, re-checked each time. */
  private readonly groupCredentials: CredentialsProvider = async (id) => {
    const g = this.groups.get(id);
    if (!g) return null;
    let merged: ImapCredentials | null = null;
    for (const accountId of [...g.members]) {
      const m = this.members.get(accountId);
      if (!m || m.group !== g) continue;
      const creds = await this.credentials(accountId);
      if (this.members.get(accountId) !== m) continue; // stopped meanwhile
      if (!creds) {
        // removed or disabled: the engine forgot it already; the mailbox goes on for the others
        await this.detach(m, false);
        continue;
      }
      if (this.identify(accountId, creds).key !== m.identity) {
        // its password (or server) changed: it leaves this session and logs in with its own credentials
        await this.detach(m, false, true);
        void this.start(accountId).catch((err) =>
          this.log?.warn({ err, accountId }, 'moving the account to its new mailbox failed'),
        );
        continue;
      }
      merged = merged ? mergeCreds(merged, creds) : { ...creds };
    }
    // null: the manager stops the mailbox
    return merged;
  };

  private budgetFor(reason: TickReason): number {
    if (reason === 'poll') return this.t.pollTickTimeoutMs;
    return reason === 'initial' ? this.t.initialSyncTimeoutMs : this.t.tickTimeoutMs;
  }

  /** The manager's wall clock for a mailbox's tick: the budgets of its accounts, plus one for a joiner. */
  private readonly tickBudget: Budget = (id, ms, reason) => {
    const g = this.groups.get(id);
    if (!g || g.members.size <= 1) return ms;
    let sum = ms;
    for (const accountId of g.members) {
      const m = this.members.get(accountId);
      sum += this.budgetFor(m?.needsInitial && reason !== 'poll' ? 'initial' : reason);
    }
    return sum;
  };

  /**
   * One tick of the mailbox: the engine's tick once per attached account, one after the other, on the same
   * session, each within a wall clock of its own. An account attached while it runs is taken before it
   * ends. A failure of the session (it broke, or the server refused a command) is the mailbox's and goes up
   * to the manager, which handles it as before; a failure or overrun of one account's own sync stays with
   * that account and never drops the others' session.
   */
  private readonly groupTick: TickHandler = async ({ accountId: id, client, reason, mode }) => {
    const g = this.groups.get(id);
    if (!g) return;
    const done = new Set<string>();
    const failures: Array<{ m: Member; err: unknown }> = [];
    g.fanning++;
    try {
      for (;;) {
        const todo = [...g.members].filter((a) => !done.has(a));
        if (todo.length === 0) break;
        for (const accountId of todo) {
          done.add(accountId);
          const m = this.members.get(accountId);
          if (!m || m.group !== g || m.running) continue;
          const first = m.needsInitial;
          const own: TickReason = first && mode === 'persistent' ? 'initial' : reason;
          m.tried++;
          let settled = false;
          const run = this.tick({ accountId, client, reason: own, mode }).finally(() => {
            settled = true;
          });
          try {
            // alone, the manager's own wall clock is the account's, exactly as without sharing
            if (g.members.size <= 1) await run;
            else {
              const ms = this.budgetFor(own);
              await withTimeout(run, ms, `Sync wall-clock timeout (${Math.round(ms / 1000)}s)`);
            }
          } catch (err) {
            if (!settled) {
              const running = run.then(
                () => {},
                () => {},
              );
              m.running = running;
              void running.then(() => {
                if (m.running === running) m.running = null;
              });
            }
            failures.push({ m, err });
            continue;
          }
          if (this.members.get(accountId) !== m) continue;
          m.needsInitial = false;
          const cleared = this.memberOk(m);
          // the manager announces the mailbox after a connect's first tick; a later joiner hears it here
          if (first && reason !== 'initial' && !cleared) this.announce(m);
        }
      }
    } finally {
      g.fanning--;
    }
    const [first] = failures;
    if (!first) return;
    // alone on the mailbox: exactly the manager's own handling, as without sharing
    if (done.size <= 1) throw first.err;
    const session = failures.find((f) => sessionFailure(f.err, client));
    if (session) throw session.err;
    for (const f of failures) this.memberFailed(f.m, f.err);
  };

  /** A good tick of the account; true when it cleared its own error (and said so). */
  private memberOk(m: Member): boolean {
    m.ownFailures = 0;
    m.lastOkAt = Date.now();
    if (m.ownError === null) return false;
    m.ownError = null;
    if (this.inner.health(m.group.id).lastError) return false;
    this.emit({ type: 'account_connected', accountId: m.accountId });
    return true;
  }

  private memberFailed(m: Member, err: unknown): void {
    if (this.members.get(m.accountId) !== m) return;
    const { accountId } = m;
    const text = extractImapError(err);
    m.ownFailures++;
    this.log?.warn(
      { accountId, mailbox: m.group.id, failures: m.ownFailures, err: scrubEmails(text) },
      'account sync failed on a shared mailbox',
    );
    this.emit({ type: 'warning', accountId, kind: 'tick_failed', message: text });
    if (m.ownFailures === this.memberFailAfter && m.ownError === null) {
      m.ownError = `IMAP sync keeps failing: ${m.ownFailures} ticks in a row failed (last: ${text})`;
      this.log?.error(
        { accountId, failures: m.ownFailures },
        'account sync keeps failing on a shared mailbox',
      );
      this.emit({ type: 'account_error', accountId, error: m.ownError, code: 'connection' });
    }
  }

  /**
   * An event of a mailbox, once per account on it, under that account's id. "Connected" skips an account
   * whose own sync keeps failing: its error stays until its own next good tick.
   */
  private fanOut(e: ConnEvent): void {
    const g = this.groups.get(e.accountId);
    if (!g) return;
    for (const accountId of [...g.members]) {
      if (e.type === 'account_connected' && this.members.get(accountId)?.ownError) continue;
      this.emit({ ...e, accountId });
    }
  }

  private emit(e: ConnEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch (err) {
        this.log?.error({ err, event: e.type }, 'connection event listener threw');
      }
    }
  }
}

/** The mailbox's credentials: the oldest account orders the per-host budget, the shortest interval wins. */
function mergeCreds(a: ImapCredentials, b: ImapCredentials): ImapCredentials {
  const time = (c: ImapCredentials) =>
    c.createdAt ? new Date(c.createdAt).getTime() : Number.NEGATIVE_INFINITY;
  const out = { ...a };
  if (time(b) < time(a)) out.createdAt = b.createdAt ?? null;
  if (
    b.syncIntervalMs !== undefined &&
    (a.syncIntervalMs === undefined || b.syncIntervalMs < a.syncIntervalMs)
  )
    out.syncIntervalMs = b.syncIntervalMs;
  return out;
}

/** What an IMAP server said (imapflow's errors), as opposed to the database, SMTP or anything else. */
function fromImapServer(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  // nodemailer's SMTP errors carry a numeric responseCode; imapflow's never do
  if (typeof e.responseCode === 'number') return false;
  return (
    e.authenticationFailed === true ||
    typeof e.responseText === 'string' ||
    typeof e.serverResponseCode === 'string' ||
    typeof e.responseStatus === 'string'
  );
}

/**
 * A failure of the session itself: it no longer works, or the IMAP server refused a login or the
 * connection. Anything else (a timeout of one account's work, a pool that had no session free, an
 * auth-looking text from another protocol) is that account's own.
 */
function sessionFailure(err: unknown, client: ImapFlow): boolean {
  if (!client.usable) return true;
  return fromImapServer(err) && failureClass(extractImapError(err)) !== 'other';
}
