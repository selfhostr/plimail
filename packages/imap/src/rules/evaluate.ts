// Inbox rules and block list, as the old engine ran them on new INBOX mail (behaviour, written anew):
// 1. Only rows an incremental sync just inserted into INBOX are looked at; the block list runs first.
// 2. Block list: the user's addresses, compared lower-cased and whole with the From address. A blocked
//    message goes to Trash and skips the rules; with no Trash, or when that move fails, the rules run.
// 3. Rules: the user's enabled rules for this account or for every account, by priority then age.
//    No condition never matches; AND (the default) needs every condition, OR needs one.
// 4. Both sides are trimmed and lower-cased; a blank rule value never matches, whatever the operator.
//    regex runs on the raw value, case-insensitive; an unsafe or invalid pattern never matches.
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

export type Destination = { kind: 'move'; folder: string } | { kind: 'archive' } | { kind: 'trash' };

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
};

export const RULE_CATEGORIES: ReadonlySet<string> = new Set([
  'primary',
  'newsletter',
  'promotion',
  'automated',
  'social',
]);

const MAX_PATTERN = 200;
/** A regex reads this much of a field at most: even one unbounded quantifier is quadratic in the input. */
export const REGEX_INPUT_MAX = 4096;
/** The most a pattern's bounded quantifiers may multiply the work by. */
const MAX_BOUNDED_PRODUCT = 1000;

/** The quantifier starting at `i`, if any: its upper bound (Infinity when unbounded) and its length. */
function quantifierAt(pattern: string, i: number): { max: number; length: number } | null {
  const c = pattern[i];
  let q: { max: number; length: number } | null = null;
  if (c === '*' || c === '+') q = { max: Number.POSITIVE_INFINITY, length: 1 };
  else if (c === '?') q = { max: 1, length: 1 };
  else if (c === '{') {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
    if (!m) return null; // a literal "{"
    const max = m[2] === undefined ? Number(m[1]) : m[3] === '' ? Number.POSITIVE_INFINITY : Number(m[3]);
    q = { max, length: m[0].length };
  }
  if (q && pattern[i + q.length] === '?') q.length++; // lazy
  return q;
}

/**
 * True for a pattern that must not run: too long, invalid, or able to backtrack badly. Exponential: a
 * quantified group that itself holds a quantifier or an alternation. Polynomial: each unbounded quantifier
 * multiplies the work by the input length (".*.*.*x" is quartic once the start positions are counted),
 * so a pattern may hold one, and its bounded ones may multiply the work by MAX_BOUNDED_PRODUCT at most.
 * Rules run on every incoming message, on the event loop, so one bad pattern would stall the server.
 */
export function isUnsafePattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN) return true;
  try {
    new RegExp(pattern);
  } catch {
    return true;
  }
  const groups: Array<{ quantified: boolean; alternation: boolean }> = [];
  let unbounded = 0;
  let product = 1;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '[') {
      for (i++; i < pattern.length && pattern[i] !== ']'; i++) if (pattern[i] === '\\') i++;
      continue;
    }
    const top = groups[groups.length - 1];
    if (c === '(') {
      groups.push({ quantified: false, alternation: false });
      if (pattern[i + 1] === '?') i++; // (?: (?= (?<name> … : not a quantifier
      continue;
    }
    if (c === '|') {
      if (top) top.alternation = true;
      continue;
    }
    const q = quantifierAt(pattern, i);
    if (q) {
      if (top) top.quantified = true;
      if (q.max === Number.POSITIVE_INFINITY) unbounded++;
      else product *= q.max + 1;
      if (unbounded > 1 || product > MAX_BOUNDED_PRODUCT) return true;
      i += q.length - 1;
      continue;
    }
    if (c === ')') {
      const inner = groups.pop();
      if (!inner) continue;
      if (quantifierAt(pattern, i + 1) && (inner.quantified || inner.alternation)) return true;
      const outer = groups[groups.length - 1];
      if (outer && inner.quantified) outer.quantified = true;
    }
  }
  return false;
}

const fold = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

function test(operator: unknown, field: string | null | undefined, ruleValue: unknown): boolean {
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
      return !isUnsafePattern(raw) && new RegExp(raw, 'i').test((field ?? '').slice(0, REGEX_INPUT_MAX));
    default:
      return false;
  }
}

export function conditionMatches(condition: unknown, msg: RuleMessage): boolean {
  if (condition === null || typeof condition !== 'object') return false;
  const { field, operator, value, headerName } = condition as RuleCondition;
  switch (field) {
    case 'from': {
      if (operator === 'not_contains')
        return test(operator, msg.fromEmail, value) && test(operator, msg.fromName, value);
      return test(operator, msg.fromEmail, value) || test(operator, msg.fromName, value);
    }
    case 'to': {
      if (msg.to.length === 0) return false;
      if (operator === 'not_contains') {
        return msg.to.every((a) => test(operator, a.email, value) && test(operator, a.name, value));
      }
      return msg.to.some((a) => test(operator, a.email, value) || test(operator, a.name, value));
    }
    case 'subject':
      return test(operator, msg.subject, value);
    case 'has_attachment':
      return msg.hasAttachments;
    case 'read_status':
      return value === 'read' ? msg.isRead : !msg.isRead;
    case 'body':
      return test(operator, msg.bodyText, value);
    case 'header': {
      const name = fold(typeof headerName === 'string' ? headerName : '');
      return name !== '' && test(operator, msg.headers[name] ?? '', value);
    }
    default:
      return false;
  }
}

export function ruleMatches(rule: InboxRule, msg: RuleMessage): boolean {
  if (rule.conditions.length === 0) return false;
  const one = (c: unknown) => conditionMatches(c, msg);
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

/** What the rules and the block list ask for one message. Pure: nothing is read or changed. */
export function planMessage(
  message: RuleMessage,
  rules: readonly InboxRule[],
  blocked: ReadonlySet<string>,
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
  for (const rule of rules) {
    if (!ruleMatches(rule, msg)) continue;
    plan.matched.push(rule.id);
    let destinationTaken = false;
    for (const action of rule.actions) {
      if (DESTINATIONS.has(action.type)) {
        if (destinationTaken) continue;
        destinationTaken = true;
        const dest = destinationOf(action);
        if (dest) plan.destinations.push(dest);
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
