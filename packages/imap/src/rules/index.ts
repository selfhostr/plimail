export {
  applyRulesToNewMessages,
  type NewMessage,
  type RuleForwarder,
  type RuleForwardRequest,
  type RuleProblem,
  type RulesDeps,
  type RulesOptions,
  type RulesOutcome,
} from './apply.ts';
export {
  conditionMatches,
  type Destination,
  type InboxRule,
  isBlocked,
  isUnsafePattern,
  type MessagePlan,
  planMessage,
  RULE_CATEGORIES,
  type RuleAction,
  type RuleMessage,
  ruleFromRow,
  ruleMatches,
} from './evaluate.ts';
