import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/rules.md';

/** The five categories a `set_category` action may set. */
export const RuleCategory = z.enum(['primary', 'newsletter', 'promotion', 'automated', 'social']);

/**
 * One stored rule, every column of `inbox_rules`. `conditions` and `actions` are stored as the frontend
 * sent them (after the checks of specs/api/rules.md#validation), so their items are not typed here.
 */
export const InboxRuleRow = z.object({
  id: z.string(),
  user_id: z.string(),
  account_id: z.string().nullable(),
  name: z.string(),
  enabled: z.boolean(),
  stop_processing: z.boolean(),
  priority: z.number().int(),
  condition_logic: z.string(),
  conditions: z.array(z.unknown()),
  actions: z.array(z.unknown()),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Most conditions one rule may hold (a form rule has a handful; the old backend had no cap). */
export const MAX_RULE_CONDITIONS = 20;
/** Most distinct regex patterns one user may have across enabled rules (the engine ignores any beyond this). */
export const MAX_RULE_REGEX_PATTERNS = 100;
/** Longest condition value that is a regex pattern. */
export const MAX_RULE_PATTERN_LENGTH = 200;

export const RuleIdParams = z.object({ id: z.string() });

/**
 * Body of create and update, as the rule form sends it. Only the two arrays are required; the items are
 * checked by the route (specs/api/rules.md#validation) so that each problem gets its own message. The
 * scalar fields are read as the old backend did (`name || ''`, `enabled !== false`, `!!stopProcessing`,
 * `conditionLogic === 'OR'`), so a value of another type is coerced, not refused: the route applies them.
 */
export const RuleBody = z.object({
  name: z.unknown().optional(),
  accountId: z.string().nullish(),
  conditionLogic: z.unknown().optional(),
  conditions: z.array(z.unknown()).max(MAX_RULE_CONDITIONS),
  actions: z.array(z.unknown()),
  enabled: z.unknown().optional(),
  stopProcessing: z.unknown().optional(),
});

/** Longest rule name (the column is `varchar(255)`). */
export const MAX_RULE_NAME_LENGTH = 255;

/** The most rule ids one reorder may carry (a user never has anywhere near this many rules). */
export const MAX_REORDER_IDS = 1000;
/** A rule id is a UUID; anything longer cannot match a rule. */
export const MAX_REORDER_ID_LENGTH = 64;

export const ReorderRulesBody = z.object({
  ids: z.array(z.string().max(MAX_REORDER_ID_LENGTH)).max(MAX_REORDER_IDS),
});

export const RunRulesBody = z.object({ accountId: z.string().nullish() });

/** The run goes on in the background; `rules_run_complete` on the WebSocket gives the outcome. */
export const RunRulesStarted = z.object({ ok: z.literal(true), started: z.literal(true) });

/** No rules engine is wired into this server (yet): nothing ran. */
export const RulesUnavailableBody = ErrorBody.extend({ code: z.literal('rules_unavailable') });

/** A rule as the dry run takes it: a saved one by id, or an unsaved one from the form. */
export const TestRuleBody = z.object({
  messageId: z.string(),
  ruleId: z.string().nullish(),
  rule: RuleBody.pick({
    conditionLogic: true,
    conditions: true,
    actions: true,
    stopProcessing: true,
  }).nullish(),
});

export const RuleDestination = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('move'), folder: z.string() }).meta({ id: 'RuleDestinationMove' }),
  z.object({ kind: z.literal('archive') }).meta({ id: 'RuleDestinationArchive' }),
  z.object({ kind: z.literal('trash') }).meta({ id: 'RuleDestinationTrash' }),
]);

/** What the block list and the rules would do to one message. Nothing was applied. */
export const RuleTestResult = z.object({
  messageId: z.string(),
  blocked: z.boolean(),
  /** Ids of the rules that match, in the order they run; `draft` for an unsaved rule. */
  matched: z.array(z.string()),
  forwards: z.array(z.object({ ruleId: z.string(), recipient: z.string() })),
  markRead: z.boolean(),
  star: z.boolean(),
  category: RuleCategory.nullable(),
  notify: z.boolean(),
  /** Candidates in rule order: the first that succeeds wins. */
  destinations: z.array(RuleDestination),
});

export const SenderCategoryBody = z.object({
  messageId: z.string(),
  scope: z.string(),
  category: z.string(),
  name: z.string().nullish(),
});

export const SenderCategoryResult = z.object({
  ok: z.literal(true),
  ruleId: z.string(),
  created: z.boolean(),
  scope: z.enum(['sender', 'domain']),
  /** The address (`sender`) or `@domain` (`domain`) the rule matches; the front re-labels loaded mail with it. */
  value: z.string(),
  category: RuleCategory,
  /** INBOX messages whose category changed. */
  updated: z.number().int().nonnegative(),
});

/** One blocked address, every column of `block_list`. `email_address` is trimmed and lower-cased. */
export const BlockListEntry = z.object({
  id: z.string(),
  user_id: z.string(),
  email_address: z.string(),
  created_at: z.string(),
});

export const BlockListAddBody = z.object({ emailAddress: z.unknown() });

export const BlockListIdParams = z.object({ id: z.string() });

export const rulesRoutes = defineRoutes([
  {
    id: 'rules.list',
    method: 'GET',
    path: '/api/rules',
    auth: 'session',
    responses: { 200: z.array(InboxRuleRow), 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#ruleslist`,
  },
  {
    id: 'rules.create',
    method: 'POST',
    path: '/api/rules',
    auth: 'session',
    body: RuleBody,
    responses: { 201: InboxRuleRow, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#rulescreate`,
  },
  {
    id: 'rules.update',
    method: 'PUT',
    path: '/api/rules/:id',
    auth: 'session',
    params: RuleIdParams,
    body: RuleBody,
    responses: {
      200: InboxRuleRow,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#rulesupdate`,
  },
  {
    id: 'rules.delete',
    method: 'DELETE',
    path: '/api/rules/:id',
    auth: 'session',
    params: RuleIdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#rulesdelete`,
  },
  {
    id: 'rules.reorder',
    method: 'PATCH',
    path: '/api/rules/reorder',
    auth: 'session',
    body: ReorderRulesBody,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#rulesreorder`,
  },
  {
    id: 'rules.run',
    method: 'POST',
    path: '/api/rules/run',
    auth: 'session',
    body: RunRulesBody,
    responses: {
      202: RunRulesStarted,
      401: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      500: ErrorBody,
      503: RulesUnavailableBody,
    },
    spec: `${SPEC}#rulesrun`,
  },
  {
    id: 'rules.test',
    method: 'POST',
    path: '/api/rules/test',
    auth: 'session',
    body: TestRuleBody,
    responses: {
      200: RuleTestResult,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      500: ErrorBody,
      503: RulesUnavailableBody,
    },
    spec: `${SPEC}#rulestest`,
  },
  {
    id: 'rules.setSenderCategory',
    method: 'POST',
    path: '/api/rules/sender-category',
    auth: 'session',
    body: SenderCategoryBody,
    responses: {
      200: SenderCategoryResult,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      422: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#rulessetsendercategory`,
  },
]);

export const blockListRoutes = defineRoutes([
  {
    id: 'blockList.list',
    method: 'GET',
    path: '/api/block-list',
    auth: 'session',
    responses: { 200: z.array(BlockListEntry), 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#blocklistlist`,
  },
  {
    id: 'blockList.add',
    method: 'POST',
    path: '/api/block-list',
    auth: 'session',
    body: BlockListAddBody,
    responses: { 201: BlockListEntry, 400: ErrorBody, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#blocklistadd`,
  },
  {
    id: 'blockList.remove',
    method: 'DELETE',
    path: '/api/block-list/:id',
    auth: 'session',
    params: BlockListIdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#blocklistremove`,
  },
]);
