export { type AppendResult, appendMessage } from './append.ts';
export { type CopyFailureReason, type CopyOutcome, type CopyTarget, copyMessages } from './copy.ts';
export { type DeleteReport, type DeleteTarget, removeMessages } from './delete.ts';
export { guardedExpunge } from './expunge.ts';
export {
  type FlagPushHooks,
  type FlagPushOp,
  FlagPushQueue,
  LOCAL_WINS_WINDOW_MS,
  serverMayOverwrite,
} from './flagPush.ts';
export { type FlagRefusal, type SetFlagsReport, setFlags } from './flags.ts';
export { deleteFolder, emptyFolder, ensureFolder, renameFolder } from './folders.ts';
export { compareMessageIds, type ExpectedFallback, normalizeMessageId } from './identity.ts';
export { type MarkAllReadOptions, type MarkAllReadResult, markAllRead } from './markAllRead.ts';
export {
  MARK_ALL_READ_TICK_MS,
  type MarkAllReadOp,
  MarkAllReadQueue,
  type MarkAllReadQueueHooks,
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
export { ActionError, type ActionLogger } from './types.ts';
