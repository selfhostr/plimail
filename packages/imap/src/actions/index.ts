export { type AppendResult, appendMessage } from './append.ts';
export { type CopyFailureReason, type CopyOutcome, type CopyTarget, copyMessages } from './copy.ts';
export { type DeleteReport, type DeleteTarget, removeMessages } from './delete.ts';
export { EXPUNGE_BLOCKED, type ExpungeScope, guardedExpunge, withDestructiveLock } from './expunge.ts';
export {
  type FlagPushHooks,
  type FlagPushOp,
  FlagPushQueue,
  type FlagPushTarget,
  IMAP_FLAG,
  LOCAL_WINS_WINDOW_MS,
  type LocalFlag,
  serverMayOverwrite,
} from './flagPush.ts';
export { type FlagRefusal, type SetFlagsReport, setFlags } from './flags.ts';
export { deleteFolder, emptyFolder, ensureFolder, ensureFolderPath, renameFolder } from './folders.ts';
export { compareMessageIds, type ExpectedFallback, normalizeMessageId } from './identity.ts';
export { keepsKeywords, type SetKeywordsReport, setKeywords } from './keywords.ts';
export { type MarkAllReadOptions, type MarkAllReadResult, markAllRead } from './markAllRead.ts';
export {
  MARK_ALL_READ_TICK_MS,
  type MarkAllReadOp,
  MarkAllReadQueue,
  type MarkAllReadQueueHooks,
  markAllReadOpOf,
} from './markAllReadQueue.ts';
export {
  classifyMoveBySearch,
  type MoveOutcome,
  type MoveTarget,
  moveMessages,
  pairByContent,
} from './move.ts';
export {
  type GuardKey,
  holdDestinations,
  MOVE_HOLD_TTL_MS,
  MoveGuards,
  type MoveGuardsOptions,
  type MoveHold,
} from './moveGuard.ts';
export {
  PendingJournal,
  type PendingPushStore,
  type PendingRow,
  type PendingWrite,
} from './pendingJournal.ts';
export { ActionError, type ActionLogger } from './types.ts';
