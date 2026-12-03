// Inbox rules and block list, as the old engine ran them on new INBOX mail (behaviour, written anew):
// 1. Only rows an incremental sync just inserted into INBOX are looked at; the block list runs first.
// 2. Block list: the user's addresses, compared lower-cased and whole with the From address. A blocked
//    message goes to Trash and skips the rules; with no Trash, or when that move fails, the rules run.
// 3. Rules: the user's enabled rules for this account or for every account, by priority then age.
//    No condition never matches; AND (the default) needs every condition, OR needs one.
// 4. Both sides are trimmed and lower-cased; a blank rule value never matches, whatever the operator.
//    regex runs on the raw value, case-insensitive, in bounded time (regex.ts); an unsafe or invalid pattern
//    never matches.
// 5. from: the address or the display name; not_contains needs both to miss. to: any To recipient,
//    address or name; not_contains needs every one to miss; no recipient never matches. Cc is ignored.
// 6. has_attachment ignores its value. read_status: 'read', anything else means unread. body: the stored
//    text part ('' before it is fetched). header: the named header's value.
// 7. A mark_read that matched makes later rules see the message as read. stop_processing ends the list.
// 8. A rule acts on its first destination only (move, archive, delete = to Trash); across rules the first
//    destination that succeeds wins. A move with a blank target does nothing.
// 9. Every forward of every matching rule runs before any destination, and a failed forward keeps the
//    message where it is: no destination runs. One forward per (rule, message), ever.
// 10. mark_read silences the alert, star does not; notify alerts for mail a rule filed elsewhere (never for
//    mail sent to Trash) and outranks mark_read. set_category takes one of the known categories only.

import {
  createRegexBudget,
  type RegexBudget,
  type RegexSet,
  regexMatches,
  type SkipReason,
} from './regex.ts';

export type RuleCondition = {
  field?: unknown;
  operator?: unknown;
  value?: unknown;
  headerName?: unknown;
};

export type RuleAction = { type: string; value: string };

export type InboxRule = {
  id: string;
  /** 'OR' or anything else (AND). */
  conditionLogic: string;
  conditions: readonly unknown[];
  actions: readonly RuleAction[];
  stopProcessing: boolean;
};

export type RuleMessage = {
  fromEmail: string;
  fromName: string;
  to: ReadonlyArray<{ name?: string | null; email?: string | null }>;
  subject: string;
  hasAttachments: boolean;
  isRead: boolean;
  bodyText: string;
  /** Lower-cased header name → value. */
  headers: Readonly<Record<string, string>>;
};

/** `ruleId`: the rule that asked for it (absent for the block list's trash). */
export type Destination =
  | { kind: 'move'; folder: string; ruleId?: string }
  | { kind: 'archive'; ruleId?: string }
  | { kind: 'trash'; ruleId?: string };

export type MessagePlan = {
  blocked: boolean;
  matched: string[];
  forwards: Array<{ ruleId: string; recipient: string }>;
  markRead: boolean;
  star: boolean;
  category: string | null;
  notify: boolean;
  /** Candidates in rule order: the first that succeeds wins. */
  destinations: Destination[];
  /** Regex conditions the message's budget, a deadline or an unavailable worker cut short (they did not match). */
  regexSkips?: Array<{ ruleId: string; pattern: string; reason: SkipReason }>;
};

export const RULE_CATEGORIES: ReadonlySet<string> = new Set([
  'primary',
  'newsletter',
  'promotion',
  'automated',
  'social',
]);

export {
  createRegexBudget,
  createRegexSet,
  isUnsafePattern,
  prepareRulePatterns,
  REGEX_INPUT_MAX,
  type RegexBudget,
  type RegexSet,
  releaseRegexSet,
} from './regex.ts';

const fold = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

function test(
  operator: unknown,
  field: string | null | undefined,
  ruleValue: unknown,
  budget: RegexBudget,
): boolean {
  const raw = typeof ruleValue === 'string' ? ruleValue : '';
  const want = fold(raw);
  if (want === '') return false;
  const have = fold(field);
  switch (operator) {
    case 'contains':
      return have.includes(want);
    case 'not_contains':
      return !have.includes(want);
    case 'equals':
      return have === want;
    case 'starts_with':
      return have.startsWith(want);
    case 'ends_with':
      return have.endsWith(want);
    case 'regex':
      return regexMatches(raw, field ?? '', budget);
    default:
      return false;
  }
}

/** `budget`: what this condition's regex may spend; give one per message (a fresh one by default). */
export function conditionMatches(
  condition: unknown,
  msg: RuleMessage,
  budget: RegexBudget = createRegexBudget(),
): boolean {
  if (condition === null || typeof condition !== 'object') return false;
  const { field, operator, value, headerName } = condition as RuleCondition;
  switch (field) {
    case 'from': {
      if (operator === 'not_contains')
        return test(operator, msg.fromEmail, value, budget) && test(operator, msg.fromName, value, budget);
      return test(operator, msg.fromEmail, value, budget) || test(operator, msg.fromName, value, budget);
    }
    case 'to': {
      if (msg.to.length === 0) return false;
      if (operator === 'not_contains') {
        return msg.to.every(
          (a) => test(operator, a.email, value, budget) && test(operator, a.name, value, budget),
        );
      }
      return msg.to.some(
        (a) => test(operator, a.email, value, budget) || test(operator, a.name, value, budget),
      );
    }
    case 'subject':
      return test(operator, msg.subject, value, budget);
    case 'has_attachment':
      return msg.hasAttachments;
    case 'read_status':
      return value === 'read' ? msg.isRead : !msg.isRead;
    case 'body':
      return test(operator, msg.bodyText, value, budget);
    case 'header': {
      const name = fold(typeof headerName === 'string' ? headerName : '');
      return name !== '' && test(operator, msg.headers[name] ?? '', value, budget);
    }
    default:
      return false;
  }
}

export function ruleMatches(
  rule: InboxRule,
  msg: RuleMessage,
  budget: RegexBudget = createRegexBudget(),
): boolean {
  if (rule.conditions.length === 0) return false;
  const one = (c: unknown) => conditionMatches(c, msg, budget);
  return rule.conditionLogic === 'OR' ? rule.conditions.some(one) : rule.conditions.every(one);
}

export function isBlocked(fromEmail: string, blocked: ReadonlySet<string>): boolean {
  const from = fromEmail.toLowerCase();
  return from !== '' && blocked.has(from);
}

function destinationOf(action: RuleAction): Destination | null {
  if (action.type === 'move') return action.value.trim() ? { kind: 'move', folder: action.value } : null;
  if (action.type === 'archive') return { kind: 'archive' };
  return { kind: 'trash' };
}

const DESTINATIONS = new Set(['move', 'archive', 'delete']);

/**
 * What the rules and the block list ask for one message. Pure: nothing is read or changed. `prepared`: the
 * run's patterns, compiled once for all its messages (`prepareRulePatterns`).
 */
export function planMessage(
  message: RuleMessage,
  rules: readonly InboxRule[],
  blocked: ReadonlySet<string>,
  prepared?: RegexSet,
): MessagePlan {
  const plan: MessagePlan = {
    blocked: isBlocked(message.fromEmail, blocked),
    matched: [],
    forwards: [],
    markRead: false,
    star: false,
    category: null,
    notify: false,
    destinations: [],
  };
  let msg = message;
  // One budget for every regex of this message (regex.ts).
  const budget = createRegexBudget(prepared ? { prepared } : {});
  for (const rule of rules) {
    const skipped = budget.skips.length;
    const matches = ruleMatches(rule, msg, budget);
    for (const s of budget.skips.slice(skipped)) {
      plan.regexSkips ??= [];
      if (
        !plan.regexSkips.some((k) => k.ruleId === rule.id && k.pattern === s.pattern && k.reason === s.reason)
      ) {
        plan.regexSkips.push({ ruleId: rule.id, ...s });
      }
    }
    if (!matches) continue;
    plan.matched.push(rule.id);
    let destinationTaken = false;
    for (const action of rule.actions) {
      if (DESTINATIONS.has(action.type)) {
        if (destinationTaken) continue;
        destinationTaken = true;
        const dest = destinationOf(action);
        if (dest) plan.destinations.push({ ...dest, ruleId: rule.id });
        continue;
      }
      switch (action.type) {
        case 'forward':
          plan.forwards.push({ ruleId: rule.id, recipient: action.value.trim() });
          break;
        case 'mark_read':
          plan.markRead = true;
          if (!msg.isRead) msg = { ...msg, isRead: true };
          break;
        case 'star':
          plan.star = true;
          break;
        case 'notify':
          plan.notify = true;
          break;
        case 'set_category':
          if (RULE_CATEGORIES.has(action.value)) plan.category = action.value;
          break;
      }
    }
    if (rule.stopProcessing) break;
  }
  return plan;
}

/** A stored rule row (jsonb columns as they come out of pg) → InboxRule. Malformed parts are dropped. */
export function ruleFromRow(row: {
  id: string;
  condition_logic: string;
  conditions: unknown;
  actions: unknown;
  stop_processing: boolean;
}): InboxRule {
  const actions: RuleAction[] = [];
  if (Array.isArray(row.actions)) {
    for (const a of row.actions) {
      if (a === null || typeof a !== 'object') continue;
      const { type, value } = a as { type?: unknown; value?: unknown };
      if (typeof type !== 'string') continue;
      actions.push({ type, value: typeof value === 'string' ? value : '' });
    }
  }
  return {
    id: row.id,
    conditionLogic: row.condition_logic,
    conditions: Array.isArray(row.conditions) ? row.conditions : [],
    actions,
    stopProcessing: row.stop_processing,
  };
}
