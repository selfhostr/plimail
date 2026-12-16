export { AccountErrors } from './accountErrors.ts';
export { authDelayMs, Cooldowns, refusalDelayMs } from './backoff.ts';
export { forceClose, idleOptions } from './connect.ts';
export { defaultTimings, type Timings } from './constants.ts';
export {
  classifyAccountError,
  classifyTokenRefreshError,
  extractImapError,
  isAuthFailure,
  isConnectionRefusal,
  isServerLimitFailure,
  PoolExhaustedError,
  ProviderRefusingError,
  StallError,
  syncErrorReason,
} from './errors.ts';
export {
  emptyIdleProbeHealth,
  type IdleProbeHealth,
  idleMissed,
  parseIdleProbeSeconds,
} from './idleProbe.ts';
export {
  ConnectionManager,
  type ConnectionManagerOptions,
  parseMaxPersistentPerHost,
  parseSyncIntervalFloorSeconds,
  parseSyncIntervalSeconds,
} from './manager.ts';
export {
  isOAuthAccount,
  isTokenRejection,
  OAuthAuthError,
  type OAuthFailureCode,
  type TokenProvider,
} from './oauth.ts';
export type { LeaseOptions } from './pool.ts';
export {
  type ImapProbeClient,
  type ImapProbeOptions,
  type ImapProbeResult,
  probeImapLogin,
} from './probe.ts';
export { type ProviderProfile, providerProfile } from './profiles.ts';
export {
  type MailboxConnections,
  mailboxIdentity,
  parseSharedConnections,
  SharedConnections,
  type SharedConnectionsOptions,
} from './shared.ts';
export {
  createInboxReader,
  type InboxReader,
  probeInboxStaleness,
  STALENESS_CHECK_MS,
  type StalenessAction,
  type StalenessProbe,
  SYNC_HUNG_MS,
  stalenessAction,
} from './staleness.ts';
export type * from './types.ts';
