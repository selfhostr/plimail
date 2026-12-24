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
import { defaultTimings } from './constants.ts';
import { extractImapError, loginVerdict, sessionFailure } from './errors.ts';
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
  | 'credentialsRefused'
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
  /** Logins in a row its check saw refused in unknown words: the second one counts as a refusal. */
  unclearRefusals: number;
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
  /**
   * Its proof could not be made (the server at its connection limit, the network, the host's login budget):
   * attached but not riding the session. No ticks, no events, no commands; the proof is tried again later.
   */
  pending: boolean;
  proofAttempts: number;
  proofTimer: ReturnType<typeof setTimeout> | null;
  /** Shown once its proof stayed inconclusive PROOF_ERROR_AFTER attempts; cleared when it passes. */
  proofError: string | null;
  /** Epoch ms of the latest failure behind `ownError` or `proofError`, for `lastErrorAt`. */
  errorAt: number | null;
};

const DEFAULT_MEMBER_FAIL_AFTER = 3;
const DEFAULT_REVERIFY_MS = 15 * 60_000;
/** A proof older than this is made again: a password revoked since must not let the account (re)join. */
const PROOF_FRESH_MS = 60_000;
/** Retries of an inconclusive proof: 30 s, 1, 2, 5, then every 15 min. */
const PROOF_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 900_000] as const;
/** Inconclusive proofs in a row (the first and three retries, about 8.5 min) before the account shows why. */
const PROOF_ERROR_AFTER = 4;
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
  /** The mailbox key each account proved with a login of its own, and when; dropped when it leaves. */
  private readonly proved = new Map<string, { key: string; at: number }>();
  /** The mailbox key whose secret the server refused to the account: it keeps a session of its own. */
  private readonly refused = new Map<string, string>();
  /**
   * The mailbox an account left last (its id and the identity the account had there): a "reconnect" (stop,
   * forget, start) clears that mailbox's backoff when the account comes back to it, and has the secret of the
   * others' session checked when it comes back with other credentials.
   */
  private readonly left = new Map<string, { id: string; identity: string }>();
  /** Accounts that left and whose user asked for a retry: takes effect once `attach` knows the mailbox. */
  private readonly retry = new Set<string>();
  /** Logins of an account in a row refused in unknown words: the second one counts as a refusal. */
  private readonly unclear = new Map<string, number>();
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
    const attached = this.members.get(accountId);
    // waiting for its proof: it does not ride the session, and makes no login of its own meanwhile
    if (!attached || attached.group !== group || attached.pending) return false;
    const ok = await this.inner.start(group.id);
    const m = this.members.get(accountId);
    if (!m || m.group !== group) return false;
    // alone, the mailbox's connect was its own (and said how it went); a refused proof shows its error
    if (!m.needsInitial || group.members.size <= 1) {
      if (!ok && this.refused.get(accountId) === m.identity) this.announce(m);
      return ok;
    }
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
    for (const m of this.members.values()) if (m.proofTimer) clearTimeout(m.proofTimer);
    this.members.clear();
    this.groups.clear();
    await this.inner.shutdown();
  }

  // a waiting account gets a rejected promise, never a synchronous throw
  readonly withClient: MailboxConnections['withClient'] = (accountId, fn, opts) =>
    this.members.get(accountId)?.pending
      ? Promise.reject(notConnected())
      : this.inner.withClient(this.mailbox(accountId), fn, opts);

  readonly withFreshLogin: MailboxConnections['withFreshLogin'] = (accountId, fn, opts) =>
    this.members.get(accountId)?.pending
      ? Promise.reject(notConnected())
      : this.inner.withFreshLogin(this.mailbox(accountId), fn, opts);

  /**
   * The mailbox's health, with what is the account's own on a shared mailbox: its last good sync, and its
   * error when its own sync keeps failing on a healthy session.
   */
  health(accountId: string): ConnHealth {
    const m = this.members.get(accountId);
    if (m?.pending) {
      const h = this.inner.health(accountId);
      return {
        ...h,
        state: 'reconnecting',
        problem: m.proofError
          ? `error: ${m.proofError}`
          : "waiting to check the account's credentials with the server",
        ...(m.proofError
          ? {
              state: 'failed' as const,
              lastError: m.proofError,
              lastErrorCode: 'connection' as const,
              lastErrorAt: iso(m.errorAt),
            }
          : {}),
        mode: 'persistent',
        connected: false,
        idling: false,
        idleExpected: false,
        lastSyncAt: m.lastOkAt === null ? null : new Date(m.lastOkAt).toISOString(),
        lastSyncAgeMs: Date.now() - (m.lastOkAt ?? m.attachedAt),
      };
    }
    const h = this.inner.health(this.mailbox(accountId));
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
      lastErrorAt: iso(m.errorAt),
    };
  }

  syncNow(accountId: string): Promise<void> {
    if (this.members.get(accountId)?.pending) return Promise.resolve();
    return this.inner.syncNow(this.mailbox(accountId));
  }

  joinableConnect(accountId: string): Promise<boolean> | null {
    if (this.members.get(accountId)?.pending) return null;
    return this.inner.joinableConnect(this.mailbox(accountId));
  }

  probeState(accountId: string): ReturnType<MailboxConnections['probeState']> {
    if (this.members.get(accountId)?.pending) return { connection: null, syncRunningMs: null };
    return this.inner.probeState(this.mailbox(accountId));
  }

  /**
   * The staleness probe of one account found mail missing. On a shared mailbox that proves the session deaf
   * only when that account's own sync is sound: an account whose ticks fail, overrun or have not run yet
   * misses mail on its own, and must not tear the others' session down.
   */
  recycleStale(accountId: string, connection: object, tickAfterMs: number): boolean {
    const m = this.members.get(accountId);
    if (m?.pending) return false;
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
    // the user retries: a password refused earlier is tried again (once its own backoff is cleared)
    this.refused.delete(accountId);
    const m = this.members.get(accountId);
    if (m?.pending) {
      // its own proof backoff only: an account that proved nothing never clears the mailbox's
      this.inner.forgetAccountError(accountId);
      this.emit({ type: 'account_connected', accountId });
      this.scheduleProof(m, 0);
      return;
    }
    if (m) {
      m.ownFailures = 0;
      m.ownError = null;
      this.inner.forgetAccountError(m.group.id);
      return;
    }
    // The mailbox it left is not touched yet: with other credentials it does not come back to that one, and the
    // accounts still there must not be told they are connected.
    this.retry.add(accountId);
    this.inner.forgetAccountError(accountId);
    this.emit({ type: 'account_connected', accountId });
  }

  /** The connection manager's id of the account's mailbox (tests, logs); null when not started. */
  mailboxOf(accountId: string): string | null {
    return this.members.get(accountId)?.group.id ?? null;
  }

  /** Checks the secret of every shared session again with a fresh login now (the timer's job; tests). */
  async reverifyAll(): Promise<void> {
    await Promise.all(
      [...this.groups.values()].filter((g) => g.shared && this.proven(g) > 0).map((g) => this.reverify(g)),
    );
  }

  // ---- internals

  /** The manager's id for the account: its mailbox's, or its own when not started (the manager then says so). */
  private mailbox(accountId: string): string {
    const m = this.members.get(accountId);
    // not proved yet: nothing of the mailbox's session is handed to it
    if (m?.pending) throw notConnected();
    return m?.group.id ?? accountId;
  }

  /** Accounts on the mailbox that proved their secret (or opened its session). */
  private proven(g: Group): number {
    let n = 0;
    for (const id of g.members) if (this.members.get(id)?.pending === false) n++;
    return n;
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
   * Joining a mailbox other accounts hold takes a login of its own first, unless it made one in the last
   * minute. The server refusing the secret leaves it on a session of its own (in the auth backoff that
   * refusal armed, so no second failed login follows). A proof that could not be made (connection limit,
   * network) proves nothing either way: it waits attached, without riding the session, and tries again
   * later; it never opens a second connection set.
   */
  private async attach(accountId: string, creds: ImapCredentials): Promise<Group> {
    const ident = this.identify(accountId, creds);
    const current = this.members.get(accountId);
    if (current?.identity === ident.key) return current.group;
    if (current) {
      this.log?.info({ accountId, from: current.group.id }, 'account credentials changed: new mailbox');
      await this.detach(current, true, true);
    }
    const left = this.left.get(accountId);
    this.left.delete(accountId);
    const retry = this.retry.delete(accountId);
    if (left?.identity === ident.key) {
      if (retry && left.id !== accountId) this.inner.forgetAccountError(left.id);
    } else if (left) {
      // Stopped, then back with other credentials (how the account settings change a password): a hint, as in
      // `detach`, that the old secret was revoked.
      const old = this.groups.get(left.id);
      if (old?.shared && this.proven(old) > 0) void this.reverify(old);
    }
    if (this.refused.has(accountId) && this.refused.get(accountId) !== ident.key)
      this.refused.delete(accountId);
    let target: { id: string; key: string } = ident;
    let pending = false;
    if (ident.shareable && this.refused.get(accountId) === ident.key) target = this.own(accountId);
    else {
      const held = this.groups.get(ident.id);
      if (ident.shareable && held && this.proven(held) > 0 && !this.freshProof(accountId, ident.key)) {
        const { outcome } = await this.prove(accountId, creds);
        // a start that ran meanwhile attached it already
        const raced = this.members.get(accountId);
        if (raced) return raced.group;
        if (outcome === 'ok') this.proved.set(accountId, { key: ident.key, at: Date.now() });
        else if (outcome === 'refused') {
          this.refused.set(accountId, ident.key);
          target = this.own(accountId);
        } else pending = true;
      }
    }
    let group = this.groups.get(target.id);
    if (!group) {
      group = {
        id: target.id,
        key: target.key,
        members: new Set(),
        fanning: 0,
        shared: false,
        unclearRefusals: 0,
        verifying: null,
      };
      this.groups.set(target.id, group);
    }
    group.members.add(accountId);
    if (group.members.size > 1) group.shared = true;
    const m: Member = {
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
      pending,
      proofAttempts: 0,
      proofTimer: null,
      proofError: null,
      errorAt: null,
    };
    this.members.set(accountId, m);
    if (pending) this.scheduleProof(m);
    else if (group.members.size > 1)
      this.log?.info(
        { accountId, mailbox: group.id, accounts: group.members.size },
        'account shares the IMAP connections of its mailbox',
      );
    return group;
  }

  private freshProof(accountId: string, key: string): boolean {
    const p = this.proved.get(accountId);
    return p !== undefined && p.key === key && Date.now() - p.at < PROOF_FRESH_MS;
  }

  /**
   * One login with the account's own credentials, closed at once (never while the account's own backoff
   * runs). `refused`: the IMAP server refused the secret; `inconclusive`: anything else.
   */
  private async prove(
    accountId: string,
    creds: ImapCredentials,
  ): Promise<{ outcome: 'ok' | 'refused' | 'inconclusive'; text?: string }> {
    try {
      await this.inner.checkLogin(accountId, creds, { recordAuth: true });
      this.unclear.delete(accountId);
      return { outcome: 'ok' };
    } catch (err) {
      const text = extractImapError(err);
      const verdict = loginVerdict(err);
      const unclear = verdict === 'unclear' ? (this.unclear.get(accountId) ?? 0) + 1 : 0;
      if (unclear === 0 || unclear > 1) this.unclear.delete(accountId);
      else this.unclear.set(accountId, unclear);
      const refused = verdict === 'refused' || unclear > 1;
      this.log?.warn(
        { accountId, err: scrubEmails(text) },
        refused
          ? 'the server refused the account secret: it gets IMAP connections of its own'
          : 'account login check inconclusive: it waits before riding its mailbox session',
      );
      return { outcome: refused ? 'refused' : 'inconclusive', text };
    }
  }

  private scheduleProof(m: Member, delay?: number): void {
    if (m.proofTimer) clearTimeout(m.proofTimer);
    const ms = delay ?? PROOF_RETRY_MS[Math.min(m.proofAttempts, PROOF_RETRY_MS.length - 1)] ?? 900_000;
    m.proofTimer = setTimeout(() => {
      m.proofTimer = null;
      void this.retryProof(m).catch((err) =>
        this.log?.warn({ err, accountId: m.accountId }, 'retrying the account login check failed'),
      );
    }, ms);
    m.proofTimer.unref?.();
  }

  /** A waiting account tries its proof again: rides the session once it holds, or leaves for its own. */
  private async retryProof(m: Member): Promise<void> {
    const { accountId } = m;
    const still = () => this.members.get(accountId) === m && m.pending;
    if (!still()) return;
    m.proofAttempts++;
    const creds = await this.credentials(accountId);
    if (!still()) return;
    if (!creds) {
      await this.detach(m, true);
      return;
    }
    if (this.identify(accountId, creds).key !== m.identity) {
      await this.detach(m, true, false);
      await this.start(accountId);
      return;
    }
    const g = m.group;
    let outcome: 'ok' | 'refused' | 'inconclusive' = 'ok';
    let reason: string | undefined;
    if (this.proven(g) === 0) {
      // nobody on the mailbox proved its secret any more: this account's own connect is the proof, on a
      // session of its own, never on the one a former account opened
      if (this.inner.health(g.id).connected || this.inner.probeState(g.id).connection)
        await this.inner.stop(g.id);
    } else ({ outcome, text: reason } = await this.prove(accountId, creds));
    if (!still()) return;
    if (outcome === 'inconclusive') {
      if (m.proofAttempts >= PROOF_ERROR_AFTER && m.proofError === null) {
        // an account that never syncs must say why (sync_error, WS), like any account that cannot connect
        m.proofError = `could not check the credentials with the server: ${reason ?? 'unknown error'}`;
        this.emit({ type: 'account_error', accountId, error: m.proofError, code: 'connection' });
      }
      if (m.proofError !== null) m.errorAt = Date.now();
      this.scheduleProof(m);
      return;
    }
    if (outcome === 'refused') {
      this.refused.set(accountId, m.identity);
      await this.detach(m, true);
      await this.start(accountId);
      return;
    }
    if (this.proven(g) > 0) this.proved.set(accountId, { key: m.identity, at: Date.now() });
    m.pending = false;
    m.proofAttempts = 0;
    if (m.proofError !== null) {
      m.proofError = null;
      this.emit({ type: 'account_connected', accountId });
    }
    this.log?.info({ accountId, mailbox: g.id }, 'account shares the IMAP connections of its mailbox');
    const ok = await this.inner.start(g.id);
    if (this.members.get(accountId) !== m || !m.needsInitial) return;
    if (g.members.size <= 1 || this.proven(g) <= 1) {
      // its own connect: the manager announced how it went
      if (!ok && this.inner.health(g.id).lastError) this.announce(m);
      return;
    }
    await this.joinLive(m);
  }

  /**
   * Takes the account off its mailbox; the last one off stops the mailbox's connections (`stopInner`). One
   * that leaves because its credentials changed is a hint the old secret was revoked: the others' session
   * is checked again at once. When only accounts waiting for their proof stay, nobody they could have
   * proved anything to holds the session any more: it is closed, and they retry their proof at once.
   */
  private async detach(m: Member, stopInner: boolean, rekeyed = false): Promise<void> {
    const g = m.group;
    if (m.proofTimer) clearTimeout(m.proofTimer);
    m.proofTimer = null;
    if (this.members.get(m.accountId) === m) this.members.delete(m.accountId);
    g.members.delete(m.accountId);
    this.proved.delete(m.accountId);
    // an account that proved nothing never gets to clear the mailbox's backoff
    if (m.pending) this.left.delete(m.accountId);
    else if (!rekeyed) this.left.set(m.accountId, { id: g.id, identity: m.identity });
    if (g.members.size > 0) {
      if (this.proven(g) === 0 && !m.pending) {
        if (stopInner) await this.inner.stop(g.id);
        for (const id of g.members) {
          const w = this.members.get(id);
          if (w?.pending) this.scheduleProof(w, 0);
        }
        return;
      }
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
      await this.inner.syncNow(g.id, { joinRecentPoll: false });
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
   * The secret of a live shared session, checked with a fresh login. The server refusing it (the password
   * was changed there) closes the session: every account on it goes through the auth backoff and the
   * reconnect ladder, as one account with a wrong password does, so no more failed logins are made than
   * for that one account. Skipped when there is nothing live to protect (not connected, in an error or a
   * backoff) and for a poll-only mailbox, whose every poll is a fresh login already. A login that fails
   * for another reason proves nothing.
   */
  private reverify(g: Group): Promise<void> {
    if (g.verifying) return g.verifying;
    g.verifying = (async () => {
      if (this.groups.get(g.id) !== g || this.proven(g) === 0) return;
      const h = this.inner.health(g.id);
      if (!h.connected || h.mode !== 'persistent' || h.lastError || h.cooldownUntil) return;
      const creds = await this.groupCredentials(g.id).catch(() => null);
      if (!creds || this.groups.get(g.id) !== g || this.proven(g) === 0) return;
      try {
        await this.inner.checkLogin(g.id, creds);
        g.unclearRefusals = 0;
        return;
      } catch (err) {
        const text = extractImapError(err);
        const verdict = loginVerdict(err);
        if (verdict === 'unclear') g.unclearRefusals++;
        if (verdict !== 'refused' && g.unclearRefusals < 2) {
          const fields = { mailbox: g.id, err: scrubEmails(text) };
          if (verdict === null) this.log?.debug(fields, 'shared mailbox login check inconclusive');
          else this.log?.warn(fields, 'login of a shared mailbox refused in unknown words: checked again');
          return;
        }
        g.unclearRefusals = 0;
        this.log?.warn(
          { mailbox: g.id, accounts: g.members.size, err: scrubEmails(text) },
          'the server refused the credentials of a shared mailbox: its session is closed',
        );
        for (const accountId of g.members) this.proved.delete(accountId);
        this.inner.credentialsRefused(g.id, err);
      }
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
      // an account waiting for its proof lends nothing to the session (its retry re-reads its own)
      if (!m || m.group !== g || m.pending) continue;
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
      if (!m || m.pending) continue;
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
          if (!m || m.group !== g || m.running || m.pending) continue;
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
    if (m.ownError !== null) m.errorAt = Date.now();
  }

  /**
   * An event of a mailbox, once per account on it, under that account's id. "Connected" skips an account
   * whose own sync keeps failing: its error stays until its own next good tick.
   */
  private fanOut(e: ConnEvent): void {
    const g = this.groups.get(e.accountId);
    if (!g) return;
    for (const accountId of [...g.members]) {
      const m = this.members.get(accountId);
      if (!m || m.pending) continue;
      if (e.type === 'account_connected' && m.ownError) continue;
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

function notConnected(): Error {
  return new Error('IMAP account is not connected');
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
