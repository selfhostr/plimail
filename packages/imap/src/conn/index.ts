export { AccountErrors } from './accountErrors.ts';
export { authDelayMs, Cooldowns, refusalDelayMs } from './backoff.ts';
export { forceClose, idleOptions, isPrivateAddress } from './connect.ts';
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
} from './errors.ts';
export {
  ConnectionManager,
  type ConnectionManagerOptions,
  parseMaxPersistentPerHost,
  parseSyncIntervalSeconds,
} from './manager.ts';
export type { LeaseOptions } from './pool.ts';
export { type ProviderProfile, providerProfile } from './profiles.ts';
export type * from './types.ts';
