export { CARRY_TTL_MS, type CarriedState, type DroppedRow, MAX_CARRIES, MovedRowCarry } from './carry.ts';
export {
  BUILTIN_SOCIAL_SETS,
  classifyCategory,
  type HeaderCategory,
  headerCategory,
  headerFields,
  isMailCategory,
  MAIL_CATEGORIES,
  type MailCategory,
  recategorizeRow,
  SHIPPING_DOMAINS,
  socialDomainsOf,
} from './classify.ts';
export {
  applyCarried,
  type CategorySettings,
  CategorySettingsCache,
  type Classifier,
  loadCategorySettings,
  movedRowState,
  RECATEGORIZE_BATCH,
  recategorize,
  setCategory,
} from './store.ts';
