export { FetchLadder, imapErrorText, isServerLimitFailure, type LadderVerdict } from './fetchLadder.ts';
export { type FolderListResult, loadFolderRoles, storeFolderList, syncFolderList } from './folderList.ts';
export { serverCapabilities, serverFolder, syncFolder } from './folderSync.ts';
export {
  type FolderEntry,
  type FolderMappings,
  type FolderRole,
  type FolderRoles,
  isTopLevel,
  parseFolderMappings,
  resolveFolderRoles,
} from './roles.ts';
export {
  LOCAL_WINS_SECONDS,
  UNFETCHABLE_ATTEMPT_THRESHOLD,
  UNFETCHABLE_RETRY_AFTER_DAYS,
} from './store.ts';
export type { FolderSyncOptions, FolderSyncResult, SyncDeps } from './types.ts';
