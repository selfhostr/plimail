export { INLINE_IMAGE_REPEAT_BUDGET, MAX_INLINE_IMAGE_BYTES } from './download.ts';
export {
  isProviderRefusal,
  PREFETCH_MAX_CONSECUTIVE_ERRORS,
  type PrefetchDeps,
  type PrefetchResult,
  prefetchRecentBodies,
  QUIET_WINDOW_MS,
  recentUnreadWithoutBody,
} from './prefetch.ts';
export {
  type AttachmentStream,
  BODY_FETCH_TIMEOUT_MS,
  type BodyRef,
  type BodyService,
  type BodyServiceDeps,
  createBodyService,
  isTransientImapError,
} from './service.ts';
export { snippetFromBody } from './snippet.ts';
export type { AttachmentEntry } from './structure.ts';
