// The checks a rule goes through before it is stored or dry-run: specs/api/rules.md#validation.
import { MAX_RULE_CONDITIONS, MAX_RULE_PATTERN_LENGTH } from '@plimail/contract';

export const RULE_CATEGORIES: ReadonlySet<string> = new Set([
  'primary',
  'newsletter',
  'promotion',
  'automated',
  'social',
]);

const NEEDS_VALUE = new Set(['from', 'to', 'subject', 'body', 'header']);
const DESTINATIONS = new Set(['move', 'archive', 'delete']);
/** Kept once per rule: the first of each wins. */
const ONCE = new Set(['forward', 'set_category', 'notify']);
const PLAIN_ADDRESS = /^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/;

const blank = (v: unknown) => (v === undefined || v === null ? '' : String(v)).trim() === '';

/** First problem with the conditions, or null. `unsafe` is the engine's regex guard. */
export function conditionProblem(
  conditions: readonly unknown[],
  unsafe: (p: string) => boolean,
): string | null {
  if (conditions.length > MAX_RULE_CONDITIONS) {
    return `A rule may have at most ${MAX_RULE_CONDITIONS} conditions`;
  }
  for (const raw of conditions) {
    if (raw === null || typeof raw !== 'object') return 'Each condition must have a valid field';
    const c = raw as Record<string, unknown>;
    if (typeof c.field !== 'string') return 'Each condition must have a valid field';
    if (NEEDS_VALUE.has(c.field) && blank(c.value)) return 'Condition value cannot be empty';
    if (c.field === 'header' && blank(c.headerName)) return 'Header name is required for header conditions';
    if (c.field === 'read_status' && c.value !== 'read' && c.value !== 'unread') {
      return 'Read status condition must be "read" or "unread"';
    }
    if (c.operator === 'regex' && String(c.value ?? '').length > MAX_RULE_PATTERN_LENGTH) {
      return `A regex pattern may have at most ${MAX_RULE_PATTERN_LENGTH} characters`;
    }
    if (c.operator === 'regex' && unsafe(typeof c.value === 'string' ? c.value : String(c.value ?? ''))) {
      return 'Regex pattern is invalid or too complex (possible catastrophic backtracking)';
    }
  }
  return null;
}

/** The distinct non-blank regex patterns of these conditions, as written (the engine counts them the same way). */
export function regexPatterns(conditions: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(conditions)) return out;
  for (const raw of conditions) {
    if (raw === null || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    if (c.operator === 'regex' && typeof c.value === 'string' && c.value.trim() !== '') out.add(c.value);
  }
  return out;
}

export type Action = { type: string; value?: unknown } & Record<string, unknown>;

/** Drops malformed entries and repeats (one destination, one forward, one category, one notify); trims move and forward values. */
export function normalizeActions(actions: readonly unknown[]): Action[] {
  const seen = new Set<string>();
  const out: Action[] = [];
  for (const raw of actions) {
    if (raw === null || typeof raw !== 'object') continue;
    const a = raw as Action;
    if (typeof a.type !== 'string') continue;
    const slot = DESTINATIONS.has(a.type) ? 'destination' : ONCE.has(a.type) ? a.type : null;
    if (slot) {
      if (seen.has(slot)) continue;
      seen.add(slot);
    }
    const trim = (a.type === 'move' || a.type === 'forward') && typeof a.value === 'string';
    out.push(trim ? { ...a, value: (a.value as string).trim() } : a);
  }
  return out;
}

/** First problem with normalized actions, or null. */
export function actionProblem(actions: readonly Action[]): string | null {
  for (const a of actions) {
    if (a.type === 'set_category' && !(typeof a.value === 'string' && RULE_CATEGORIES.has(a.value))) {
      return 'Set category action requires one of: primary, newsletter, promotion, automated, social';
    }
    if (a.type === 'forward') {
      const v = typeof a.value === 'string' ? a.value.trim() : '';
      if (!PLAIN_ADDRESS.test(v) || /[\r\n\0]/.test(v))
        return 'Forward action requires one valid email address';
    }
  }
  return null;
}

export type CheckedRule = { actions: Action[] } | { error: string };

/** Validation then normalization of a rule's conditions and actions. `move` goes for an every-account rule. */
export function checkRule(
  conditions: readonly unknown[],
  actions: readonly unknown[],
  forAccount: boolean,
  unsafe: (p: string) => boolean,
): CheckedRule {
  const c = conditionProblem(conditions, unsafe);
  if (c) return { error: c };
  const normalized = normalizeActions(actions);
  const a = actionProblem(normalized);
  if (a) return { error: a };
  return { actions: forAccount ? normalized : normalized.filter((x) => x.type !== 'move') };
}
