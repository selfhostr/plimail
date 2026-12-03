// One set of IMAP connections per real mailbox (#49, phase 2). Two Plimail accounts, often of two users,
// that point at the same mailbox with the same credentials share the persistent IDLE session, the command
// pool and the per-host budget of the connection manager underneath. Everything else stays per Plimail
// account: every sync tick runs once per attached account and writes that account's own rows, and every
// event goes out under that account's id, so it reaches its owner only.
import { createHmac, randomBytes } from 'node:crypto';
import type { Logger } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { extractImapError, failureClass } from './errors.ts';
import type { ConnectionManager } from './manager.ts';
import { withTimeout } from './pool.ts';
import type { ConnEvent, ConnHealth, CredentialsProvider, ImapCredentials, TickHandler } from './types.ts';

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
>;

export type SharedConnectionsOptions = {
  /** Credentials of one Plimail account (the engine's provider). */
  credentials: CredentialsProvider;
  /** The sync tick of one Plimail account (the engine's). */
  tick: TickHandler;
  /** Builds the connection manager around the mailbox-level provider and tick this layer hands it. */
  connect: (opts: { credentials: CredentialsProvider; tick: TickHandler }) => MailboxConnections;
  /** IMAP_SHARED_CONNECTIONS. Off: every account keeps connections of its own, as before. Default on. */
  share?: boolean;
  /** Wall clock of the first tick of an account that joins a mailbox already connected. */
  initialSyncTimeoutMs: number;
  /** Own sync failures in a row of one account of a shared mailbox before they show as its error. */
  memberFailAfter?: number;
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
 * verifies: an account joins a session only by holding the very secret that opened it. Only
 * password logins share, and only with the very same secret: an account whose password differs (wrong,
 * older, newer) never rides on the session another account's password opened. OAuth accounts never share:
 * each holds a token of its own that can be revoked on its own.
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
  /** A fan-out tick is iterating the members: an account attached now is picked up before it ends. */
  fanning: boolean;
};

type Member = {
  accountId: string;
  group: Group;
  /** Its first tick (folder list, full STATUS pass, first INBOX sync) has not run yet. */
  needsInitial: boolean;
  /** Its own first tick, run outside the mailbox's tick because it joined a live session. */
  initialRun: Promise<void> | null;
  /** Its own sync failed this many ticks in a row while the shared session was fine. */
  ownFailures: number;
  /** Shown as its error once ownFailures reached memberFailAfter; cleared by its next good tick. */
  ownError: string | null;
};

const DEFAULT_MEMBER_FAIL_AFTER = 3;

/**
 * Wraps the connection manager so that it runs one connection set per real mailbox. To the engine it looks
 * like the manager itself (the same methods, by Plimail account id).
 */
export class SharedConnections {
  private readonly inner: MailboxConnections;
  private readonly credentials: CredentialsProvider;
  private readonly tick: TickHandler;
  private readonly share: boolean;
  private readonly initialSyncTimeoutMs: number;
  private readonly memberFailAfter: number;
  private readonly log: Logger | undefined;
  /** Keys the mailbox digests: never derivable from a log line, and never the same in two processes. */
  private readonly secret = randomBytes(32);
  private readonly groups = new Map<string, Group>();
  private readonly members = new Map<string, Member>();
  /** The mailbox an account left last, so a "reconnect" (stop, forget, start) clears that mailbox's backoff. */
  private readonly lastGroup = new Map<string, string>();
  private readonly listeners = new Set<(e: ConnEvent) => void>();

  constructor(opts: SharedConnectionsOptions) {
    this.credentials = opts.credentials;
    this.tick = opts.tick;
    this.share = opts.share ?? true;
    this.initialSyncTimeoutMs = opts.initialSyncTimeoutMs;
    this.memberFailAfter = opts.memberFailAfter ?? DEFAULT_MEMBER_FAIL_AFTER;
    this.log = opts.logger;
    this.inner = opts.connect({ credentials: this.groupCredentials, tick: this.groupTick });
    this.inner.on((e) => this.fanOut(e));
  }

  on(listener: (e: ConnEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Attaches the account to its mailbox and connects the mailbox when it is not yet. An account that joins
   * a mailbox already connected gets a first tick of its own on that session; no new login is made.
   */
  async start(accountId: string): Promise<boolean> {
    const creds = await this.credentials(accountId);
    if (!creds) {
      await this.stop(accountId);
      return false;
    }
    const group = await this.attach(accountId, creds);
    const ok = await this.inner.start(group.id);
    const m = this.members.get(accountId);
    if (!m || m.group !== group) return false;
    if (!m.needsInitial) return ok;
    // the mailbox was connected already: its connect's first tick did not include this account
    return this.joinLive(m);
  }

  async stop(accountId: string): Promise<void> {
    const m = this.members.get(accountId);
    if (!m) return;
    await this.detach(m, true);
  }

  async shutdown(): Promise<void> {
    this.members.clear();
    this.groups.clear();
    await this.inner.shutdown();
  }

  readonly withClient: MailboxConnections['withClient'] = (accountId, fn, opts) =>
    this.inner.withClient(this.mailbox(accountId), fn, opts);

  readonly withFreshLogin: MailboxConnections['withFreshLogin'] = (accountId, fn, opts) =>
    this.inner.withFreshLogin(this.mailbox(accountId), fn, opts);

  /** The mailbox's health; an account whose own sync keeps failing on a healthy session shows that too. */
  health(accountId: string): ConnHealth {
    const h = this.inner.health(this.mailbox(accountId));
    const own = this.members.get(accountId)?.ownError;
    if (!own || h.lastError) return h;
    return { ...h, state: 'failed', problem: `error: ${own}`, lastError: own, lastErrorCode: 'connection' };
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

  recycleStale(accountId: string, connection: object, tickAfterMs: number): boolean {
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
    this.emitTo(accountId, { type: 'account_connected', accountId });
  }

  /** The connection manager's id of the account's mailbox (tests, logs); null when not started. */
  mailboxOf(accountId: string): string | null {
    return this.members.get(accountId)?.group.id ?? null;
  }

  // ---- internals

  /** The manager's id for the account: its mailbox's, or its own when not started (the manager then says so). */
  private mailbox(accountId: string): string {
    return this.members.get(accountId)?.group.id ?? accountId;
  }

  private keyOf(accountId: string, creds: ImapCredentials): { id: string; key: string } {
    const identity = this.share ? mailboxIdentity(creds) : null;
    if (identity === null) return { id: accountId, key: `account:${accountId}` };
    const digest = createHmac('sha256', this.secret).update(identity).digest('hex');
    // the whole digest: two different secrets can never land on one id
    return { id: `mbx:${digest}`, key: `mailbox:${digest}` };
  }

  /** Puts the account on the mailbox its credentials name, leaving the one it was on when they changed. */
  private async attach(accountId: string, creds: ImapCredentials): Promise<Group> {
    const { id, key } = this.keyOf(accountId, creds);
    const current = this.members.get(accountId);
    if (current?.group.key === key) return current.group;
    if (current) {
      this.log?.info(
        { accountId, from: current.group.id, to: id },
        'account credentials changed: new mailbox',
      );
      await this.detach(current, true);
    }
    let group = this.groups.get(id);
    if (!group) {
      group = { id, key, members: new Set(), fanning: false };
      this.groups.set(id, group);
    }
    group.members.add(accountId);
    this.lastGroup.delete(accountId);
    this.members.set(accountId, {
      accountId,
      group,
      needsInitial: true,
      initialRun: null,
      ownFailures: 0,
      ownError: null,
    });
    if (group.members.size > 1)
      this.log?.info(
        { accountId, mailbox: group.id, accounts: group.members.size },
        'account shares the IMAP connections of its mailbox',
      );
    return group;
  }

  /** Takes the account off its mailbox; the last one off stops the mailbox's connections (`stopInner`). */
  private async detach(m: Member, stopInner: boolean): Promise<void> {
    const g = m.group;
    if (this.members.get(m.accountId) === m) this.members.delete(m.accountId);
    g.members.delete(m.accountId);
    this.lastGroup.set(m.accountId, g.id);
    if (g.members.size > 0 || this.groups.get(g.id) !== g) return;
    this.groups.delete(g.id);
    if (stopInner) await this.inner.stop(g.id);
  }

  /**
   * The joiner's first tick on the live session. In persistent mode the engine's tick runs on the pool, so it
   * runs here at once; a poll-only mailbox runs it inside its next poll, which this triggers.
   */
  private async joinLive(m: Member): Promise<boolean> {
    const g = m.group;
    // a tick is iterating the members right now: it takes this account before it ends
    if (g.fanning) return true;
    const h = this.inner.health(g.id);
    if (!h.connected) {
      // the next connect's first tick includes it; until then it shows the mailbox's error, if any
      if (h.lastError) this.announce(m);
      return false;
    }
    if (h.mode === 'poll-only') {
      await this.inner.syncNow(g.id);
      return this.inner.health(g.id).connected;
    }
    const { connection } = this.inner.probeState(g.id);
    if (!connection) return false;
    if (!m.initialRun) {
      m.initialRun = this.runJoinTick(m, connection as ImapFlow).finally(() => {
        m.initialRun = null;
      });
    }
    await m.initialRun;
    return this.members.get(m.accountId) === m && !m.needsInitial;
  }

  private async runJoinTick(m: Member, client: ImapFlow): Promise<void> {
    const { accountId } = m;
    try {
      await withTimeout(
        this.tick({ accountId, client, reason: 'initial', mode: 'persistent' }),
        this.initialSyncTimeoutMs,
        `Sync wall-clock timeout (${Math.round(this.initialSyncTimeoutMs / 1000)}s)`,
      );
    } catch (err) {
      if (this.members.get(accountId) !== m) return;
      const text = extractImapError(err);
      this.log?.warn({ accountId, mailbox: m.group.id }, `Initial sync skipped: ${text}`);
      // as for a first connect: the session stays, the next tick runs this account's first tick again
      this.emitTo(accountId, {
        type: 'warning',
        accountId,
        kind: 'initial_sync_failed',
        message: `Initial sync skipped: ${text}`,
      });
      return;
    }
    if (this.members.get(accountId) !== m) return;
    m.needsInitial = false;
    this.announce(m);
  }

  /**
   * Tells the account how its mailbox is, once its first tick on a session that was already announced ran:
   * the mailbox's shown error, or connected (which also clears an error the database still holds for it).
   */
  private announce(m: Member): void {
    const { accountId } = m;
    const h = this.inner.health(m.group.id);
    if (h.lastError)
      this.emitTo(accountId, {
        type: 'account_error',
        accountId,
        error: h.lastError,
        code: h.lastErrorCode ?? 'connection',
      });
    else this.emitTo(accountId, { type: 'account_connected', accountId });
  }

  /** The connection manager reads the credentials of a mailbox: those of its accounts, re-checked each time. */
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
      if (this.keyOf(accountId, creds).key !== g.key) {
        // its password (or server) changed: it leaves this session and logs in with its own credentials
        await this.detach(m, false);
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

  /**
   * One tick of the mailbox: the engine's tick once per attached account, one after the other, on the same
   * session. An account attached while it runs is taken before it ends. A failure of the session (it broke,
   * timed out, the server refused) is the mailbox's and goes up to the manager, which handles it as before;
   * a failure of one account's own sync stays with that account and never drops the others' session.
   */
  private readonly groupTick: TickHandler = async ({ accountId: id, client, reason, mode }) => {
    const g = this.groups.get(id);
    if (!g) return;
    const done = new Set<string>();
    const failures: Array<{ m: Member; err: unknown }> = [];
    g.fanning = true;
    try {
      for (;;) {
        const todo = [...g.members].filter((a) => !done.has(a));
        if (todo.length === 0) break;
        for (const accountId of todo) {
          done.add(accountId);
          const m = this.members.get(accountId);
          if (!m || m.group !== g || m.initialRun) continue;
          const first = m.needsInitial;
          const own = first && mode === 'persistent' ? 'initial' : reason;
          try {
            await this.tick({ accountId, client, reason: own, mode });
          } catch (err) {
            failures.push({ m, err });
            continue;
          }
          if (this.members.get(accountId) !== m) continue;
          m.needsInitial = false;
          this.memberOk(m);
          // the manager announces the mailbox after a connect's first tick; a later joiner hears it here
          if (first && reason !== 'initial') this.announce(m);
        }
      }
    } finally {
      g.fanning = false;
    }
    if (failures.length === 0) return;
    const [first] = failures;
    // alone on the mailbox: exactly the manager's own handling, as without sharing
    if (first && done.size <= 1) throw first.err;
    const shared = failures.find((f) => sessionFailure(f.err, client));
    if (shared) throw shared.err;
    for (const f of failures) this.memberFailed(f.m, f.err);
  };

  private memberOk(m: Member): void {
    m.ownFailures = 0;
    if (m.ownError === null) return;
    m.ownError = null;
    if (!this.inner.health(m.group.id).lastError)
      this.emitTo(m.accountId, { type: 'account_connected', accountId: m.accountId });
  }

  private memberFailed(m: Member, err: unknown): void {
    if (this.members.get(m.accountId) !== m) return;
    const { accountId } = m;
    const text = extractImapError(err);
    m.ownFailures++;
    this.log?.warn(
      { accountId, mailbox: m.group.id, failures: m.ownFailures },
      `account sync failed: ${text}`,
    );
    this.emitTo(accountId, { type: 'warning', accountId, kind: 'tick_failed', message: text });
    if (m.ownFailures === this.memberFailAfter && m.ownError === null) {
      m.ownError = `IMAP sync keeps failing: ${m.ownFailures} ticks in a row failed (last: ${text})`;
      this.log?.error({ accountId, failures: m.ownFailures }, m.ownError);
      this.emitTo(accountId, { type: 'account_error', accountId, error: m.ownError, code: 'connection' });
    }
  }

  /** An event of a mailbox, once per account on it, under that account's id. */
  private fanOut(e: ConnEvent): void {
    const g = this.groups.get(e.accountId);
    if (!g) return;
    for (const accountId of [...g.members]) this.emitTo(accountId, { ...e, accountId });
  }

  private emitTo(_accountId: string, e: ConnEvent): void {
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

/** A failure of the session itself, as opposed to one account's own sync work. */
function sessionFailure(err: unknown, client: ImapFlow): boolean {
  if (!client.usable) return true;
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'StallError')) return true;
  return failureClass(extractImapError(err)) !== 'other';
}
