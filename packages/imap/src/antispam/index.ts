export { type SpamMessage, spamTokens } from './features.ts';
export {
  FOLDER_EXAMPLES,
  HAM_AGE_DAYS,
  learnFromFolders,
  learnFromMark,
  type MarkLearned,
  markedMessage,
  modelSummary,
} from './learn.ts';
export {
  classify,
  type Evidence,
  HEURISTICS,
  learned,
  MIN_EXAMPLES,
  type SpamModel,
  type SpamVerdict,
  type TokenCounts,
} from './model.ts';
export { filterJunk, type JunkFilterDeps, type JunkFilterOutcome, type Spared } from './screen.ts';
export {
  createSpamStore,
  DEFAULT_SETTINGS,
  exampleKey,
  LOG_DAYS,
  MAX_THRESHOLD,
  MIN_THRESHOLD,
  type SpamLabel,
  type SpamRow,
  type SpamSettings,
  type SpamStore,
} from './store.ts';
