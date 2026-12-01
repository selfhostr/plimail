import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import type { AccountErrorCode } from './errors.ts';

/**
 * What the connection layer needs to know about an account. Defined here rather than in
 * `contract`/`core`, which other people own; the wiring maps an `email_accounts` row onto it.
 */
export type ImapCredentials = {
  host: string;
  port: number;
  /**
   * Implicit TLS. `false` is STARTTLS, required unless the policy allows insecure TLS (then
   * opportunistic: plain text when the server does not offer it).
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
  /** Allow plain-text IMAP and, together with the account flag, skipping certificate checks. */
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

export type ConnWarningKind = 'idle_not_running' | 'sync_stale' | 'initial_sync_failed' | 'tick_failed';

export type ConnEvent =
  | { type: 'account_connected'; accountId: string }
  | { type: 'account_error'; accountId: string; error: string; code: AccountErrorCode }
  | { type: 'exists_hint'; accountId: string; delta: number }
  /** Debounced flag push on the persistent INBOX: run a flag-range sync. */
  | { type: 'flags_changed'; accountId: string }
  /** Debounced expunge push on the persistent INBOX: reconcile deletes. */
  | { type: 'expunged'; accountId: string }
  | { type: 'disconnected'; accountId: string; reason: string }
  | { type: 'warning'; accountId: string; kind: ConnWarningKind; message: string };

export type ConnHealth = {
  mode: 'persistent' | 'poll-only' | 'stopped';
  connected: boolean;
  idling: boolean;
  /** The server advertises IDLE and the profile does not opt out: `idling` must be true. */
  idleExpected: boolean;
  /** Consecutive health checks that found an IDLE-capable connection not idling. */
  idleMissStreak: number;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorCode: AccountErrorCode | null;
  /** ISO time until which connects are refused by a backoff ladder. */
  cooldownUntil: string | null;
  pool: { size: number; idle: number; waiting: number };
};
