import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import type { AccountErrorCode } from './errors.ts';
import type { FlagsPush } from './flagsPush.ts';
import type { IdleProbeHealth } from './idleProbe.ts';

/**
 * What the connection layer needs to know about an account. Defined here rather than in
 * `contract`/`core`, which other people own; the wiring maps an `email_accounts` row onto it.
 */
export type ImapCredentials = {
  /** The user the account belongs to: what a server may hold of the process is counted for him. */
  ownerId?: string;
  host: string;
  port: number;
  /**
   * Implicit TLS. `false` is STARTTLS, required unless core's `plainTextAllowed` lets this account go on in
   * plain text when the server does not offer it.
   */
  secure: boolean;
  user: string;
  pass?: string;
  /** OAuth accounts authenticate with XOAUTH2 instead of `pass`. The provider refreshes it. */
  accessToken?: string;
  oauthProvider?: 'google' | 'microsoft' | null;
  oauthTenant?: string | null;
  email?: string | null;
  /** Skip certificate checks; honoured only when the policy also allows insecure TLS. */
  skipTlsVerify?: boolean;
  /** Orders accounts of one host for the persistent budget (oldest first, missing first). */
  createdAt?: Date | string | null;
  /** The user's sync interval, already validated (see parseSyncIntervalSeconds). */
  syncIntervalMs?: number;
};

/** Returns null when the account is disabled or gone: the manager then stops it. */
export type CredentialsProvider = (accountId: string) => Promise<ImapCredentials | null>;

export type ConnKind = 'persistent' | 'pool' | 'fresh';

export type ClientFactory = (options: ImapFlowOptions) => ImapFlow;

export type HostPolicy = {
  /** Together with the account flag: skip certificate checks, and allow plain-text IMAP (`plainTextAllowed`). */
  allowInsecureTls?: boolean;
  /** Allow hosts that resolve to loopback, private or link-local addresses (the lab needs it). */
  allowPrivateHosts?: boolean;
};

/** A fixed policy, or a function read before every connect (the admin settings can change). */
export type HostPolicySource = HostPolicy | (() => Promise<HostPolicy>);

export type TickReason = 'initial' | 'interval' | 'new_mail' | 'manual' | 'poll';

/**
 * The sync layer's entry point. The manager calls it with a ready client (the persistent one, or a
 * fresh login for poll-only accounts), bounds it with a wall clock, and owns the error handling,
 * ladders and reconnection around it. Broadcasting sync results stays with the sync layer.
 */
export type TickHandler = (ctx: {
  accountId: string;
  client: ImapFlow;
  reason: TickReason;
  mode: 'persistent' | 'poll-only';
}) => Promise<void>;

export type ConnWarningKind =
  | 'idle_not_running'
  /** The IDLE deafness probe (rule 37a) found mail the idling session was not told about. */
  | 'idle_deaf'
  | 'sync_stale'
  | 'initial_sync_failed'
  | 'tick_failed'
  | 'reconnect_failing';

/**
 * What an account is doing, as the health check sees it:
 * - `idle`: the persistent connection runs IDLE;
 * - `syncing`: persistent and IDLE-capable, briefly out of IDLE (a command ran), not yet a miss;
 * - `polling`: poll-only, a server without IDLE, or an IDLE-capable connection that stopped idling;
 * - `reconnecting`: the persistent connection is gone and is being (or waiting to be) opened again;
 * - `failed`: an error is shown, the reconnects keep failing, or no sync succeeded for too long;
 * - `stopped`: not started.
 */
export type ConnState = 'idle' | 'syncing' | 'polling' | 'reconnecting' | 'failed' | 'stopped';

export type ConnEvent =
  | { type: 'account_connected'; accountId: string }
  | { type: 'account_error'; accountId: string; error: string; code: AccountErrorCode }
  | { type: 'exists_hint'; accountId: string; delta: number }
  /**
   * Debounced flag push on the persistent INBOX, with the changes heard (`push`, absent when none could
   * be read): applied as they are, or a sync of the folder when they cannot be.
   */
  | { type: 'flags_changed'; accountId: string; push?: FlagsPush }
  /** Debounced expunge push on the persistent INBOX: reconcile deletes. */
  | { type: 'expunged'; accountId: string }
  | { type: 'disconnected'; accountId: string; reason: string }
  | { type: 'warning'; accountId: string; kind: ConnWarningKind; message: string };

export type ConnHealth = {
  state: ConnState;
  /** Which invariant is broken, in words; null when the account is fine. */
  problem: string | null;
  mode: 'persistent' | 'poll-only' | 'stopped';
  connected: boolean;
  idling: boolean;
  /** The server advertises IDLE and the profile does not opt out: `idling` must be true. */
  idleExpected: boolean;
  /** Consecutive health checks that found an IDLE-capable connection not idling. */
  idleMissStreak: number;
  /** What the IDLE deafness probe (rule 37a) last saw. */
  idleProbe: IdleProbeHealth;
  /** Last successful sync; kept across reconnects, so its age is the account's real staleness. */
  lastSyncAt: string | null;
  /** Age of lastSyncAt, or since the account was started when it never synced. */
  lastSyncAgeMs: number;
  /** Persistent connect attempts since the last stable session (the reconnect ladder). */
  reconnectAttempts: number;
  /** ISO time before which no new persistent connect is tried; null when one may run now. */
  reconnectAfter: string | null;
  lastError: string | null;
  lastErrorCode: AccountErrorCode | null;
  /** ISO time of the latest failure behind `lastError` (a repeat of the same error moves it); null with it. */
  lastErrorAt: string | null;
  /** ISO time until which connects are refused by a backoff ladder. */
  cooldownUntil: string | null;
  pool: { size: number; idle: number; waiting: number };
};
