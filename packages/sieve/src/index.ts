export {
  type Address,
  type Lookup,
  MANAGESIEVE_PORT,
  type ManageSieveOptions,
  ManageSieveSession,
  openManageSieve,
  type ScriptInfo,
  withManageSieve,
} from './client.ts';
export { SieveError, type SieveErrorCode, UNAVAILABLE_CODES } from './errors.ts';
export type { Capabilities } from './protocol.ts';
export {
  buildSection,
  type Checked,
  MAX_RULES,
  type ManagedRead,
  type ManagedState,
  type ManagedStatus,
  RULE_ACTIONS,
  RULE_FIELDS,
  type RuleAction,
  type RuleField,
  readManaged,
  requiredExtensions,
  type SieveRule,
  SieveScriptError,
  sieveString,
  VACATION_DAYS,
  type Vacation,
  validateRules,
  validateVacation,
  writeManaged,
} from './script.ts';
