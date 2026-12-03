// What Plimail writes to a Sieve script (RFC 5228): rules made of conditions on the sender, the
// recipients, the subject or a named header, with fileinto, addflag, discard and redirect actions,
// and one out-of-office reply (RFC 5230 vacation). Validation puts them in canonical form, so the
// script generated from them parses back to the same value.

export const CONDITION_FIELDS = ['from', 'to', 'recipient', 'subject', 'header', 'size'] as const;
export const OPERATORS = ['contains', 'not_contains', 'equals', 'starts_with', 'ends_with'] as const;
/** The comparisons of a `size` condition (RFC 5228 5.9), the only ones it takes. */
export const SIZE_OPERATORS = ['over', 'under'] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];
export type Operator = (typeof OPERATORS)[number] | (typeof SIZE_OPERATORS)[number];

export type SieveCondition = {
  /** `recipient` is To or Cc; `to` is To only; `size` is the message size. */
  field: ConditionField;
  /** `over` and `under` for `size` only; the others for every other field. */
  operator: Operator;
  /** For `size`: a number of bytes with an optional `K`, `M` or `G` (`100K`), in canonical form. */
  value: string;
  /** For `header`: the header name, lower-cased. */
  headerName?: string;
};

export type SieveAction =
  | { type: 'fileinto'; folder: string }
  | { type: 'addflag'; flag: string }
  | { type: 'discard' }
  | { type: 'redirect'; address: string; copy: boolean };

export type SieveRule = {
  name: string;
  logic: 'all' | 'any';
  conditions: SieveCondition[];
  actions: SieveAction[];
  /** No later rule runs on a message this rule matched. */
  stop: boolean;
  /** Only `false` is written: the rule stays in the script but never matches. Absent means on. */
  enabled?: false;
};

export type Vacation = {
  enabled: boolean;
  subject: string;
  body: string;
  /** `YYYY-MM-DD`, inclusive, in the server's time zone. */
  start: string | null;
  end: string | null;
  days: number;
  addresses: string[];
};

export type SieveFilters = { rules: SieveRule[]; vacation: Vacation | null };

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string; index?: number };

export const MAX_RULES = 100;
export const VACATION_DAYS = { min: 1, max: 30, default: 7 } as const;
const MAX_TEXT = 500;
const MAX_NAME = 255;
const MAX_BODY = 4000;
const MAX_ADDRESSES = 20;
const MAX_CONDITIONS = 20;
const MAX_ACTIONS = 10;

export const EMAIL_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;
// RFC 5322 field name: printable ASCII but colon
const HEADER_NAME_RE = /^[!-9;-~]{1,100}$/;
// imap4flags splits a flag string on spaces: one flag per action, a system flag or a keyword atom
const SYSTEM_FLAGS = ['\\Seen', '\\Flagged', '\\Answered', '\\Draft'];
const KEYWORD_RE = /^[A-Za-z0-9_$.+-]{1,100}$/;

// C0, DEL, C1 and the Unicode line separators: none belongs in a one-line field
export function hasControl(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) return true;
  }
  return false;
}

export function oneLine(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s && s.length <= max && !hasControl(s) ? s : null;
}

export const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

// a size limit: 1 to 9 digits and an optional unit; Sieve numbers are at least 31 bits wide
const SIZE_RE = /^0*([1-9]\d{0,8})\s*([KMG])?$/i;

function checkSize(c: Record<string, unknown>): SieveCondition | string {
  if (!isOneOf(SIZE_OPERATORS, c.operator)) return 'A size condition is over or under a size';
  const m = SIZE_RE.exec(typeof c.value === 'string' ? c.value.trim() : String(c.value ?? ''));
  if (!m) return 'Enter a size such as 500K or 10M';
  return { field: 'size', operator: c.operator, value: `${m[1]}${(m[2] ?? '').toUpperCase()}` };
}

function checkCondition(raw: unknown): SieveCondition | string {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return 'Invalid condition';
  if (!isOneOf(CONDITION_FIELDS, c.field)) return 'Unknown condition field';
  if (c.field === 'size') return checkSize(c);
  if (!isOneOf(OPERATORS, c.operator)) return 'Unknown operator';
  const value = oneLine(c.value);
  if (!value) return 'Condition value cannot be empty';
  let field: ConditionField = c.field;
  const operator: Operator = c.operator;
  if (field !== 'header') return { field, operator, value };
  const name = typeof c.headerName === 'string' ? c.headerName.trim().toLowerCase() : '';
  if (!HEADER_NAME_RE.test(name)) return 'Header name is required for header conditions';
  // the same test as a field of its own: written as that field, so it reads back the same
  if (name === 'subject') field = 'subject';
  else if ((name === 'from' || name === 'to') && (operator === 'contains' || operator === 'not_contains'))
    field = name;
  return field === 'header' ? { field, operator, value, headerName: name } : { field, operator, value };
}

function checkAction(raw: unknown): SieveAction | string {
  const a = raw as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') return 'Invalid action';
  switch (a.type) {
    case 'fileinto': {
      const folder = oneLine(a.folder);
      return folder ? { type: 'fileinto', folder } : 'Choose a folder';
    }
    case 'addflag': {
      const flag = typeof a.flag === 'string' ? a.flag : '';
      const system = SYSTEM_FLAGS.find((f) => f.toLowerCase() === flag.toLowerCase());
      if (system) return { type: 'addflag', flag: system };
      return KEYWORD_RE.test(flag) ? { type: 'addflag', flag } : 'Invalid flag';
    }
    case 'discard':
      return { type: 'discard' };
    case 'redirect': {
      const address = oneLine(a.address);
      if (!address || !EMAIL_RE.test(address)) return 'Enter a valid address to redirect to';
      return { type: 'redirect', address, copy: a.copy === true };
    }
    default:
      return 'Unknown action';
  }
}

/** One rule from a client, in canonical form. */
export function validateRule(input: unknown): Checked<SieveRule> {
  const r = input as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'Invalid rule' };
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (name.length > MAX_NAME || hasControl(name)) return { ok: false, error: 'Invalid rule name' };
  const logic = r.logic === 'any' ? 'any' : 'all';
  if (!Array.isArray(r.conditions) || r.conditions.length === 0 || r.conditions.length > MAX_CONDITIONS)
    return { ok: false, error: `A rule needs 1 to ${MAX_CONDITIONS} conditions` };
  if (!Array.isArray(r.actions) || r.actions.length === 0 || r.actions.length > MAX_ACTIONS)
    return { ok: false, error: `A rule needs 1 to ${MAX_ACTIONS} actions` };
  const conditions: SieveCondition[] = [];
  for (const raw of r.conditions) {
    const c = checkCondition(raw);
    if (typeof c === 'string') return { ok: false, error: c };
    conditions.push(c);
  }
  const actions: SieveAction[] = [];
  for (const raw of r.actions) {
    const a = checkAction(raw);
    if (typeof a === 'string') return { ok: false, error: a };
    actions.push(a);
  }
  // A rule that files and flags writes its flags on the filed copies (`fileinto :flags`), so they come first.
  const files = actions.some((a) => a.type === 'fileinto');
  const flags = actions.filter((a) => a.type === 'addflag');
  const ordered =
    files && flags.length ? [...flags, ...actions.filter((a) => a.type !== 'addflag')] : actions;
  const rule: SieveRule = { name, logic, conditions, actions: ordered, stop: r.stop === true };
  if (r.enabled === false) rule.enabled = false;
  return { ok: true, value: rule };
}

function isDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
}

/** An out-of-office reply from a client, in canonical form. One that is off keeps its text. */
export function validateVacation(input: unknown): Checked<Vacation> {
  const v = input as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v))
    return { ok: false, error: 'Invalid out-of-office reply' };
  const enabled = v.enabled === true;
  const subject = typeof v.subject === 'string' ? v.subject.trim() : '';
  if (subject.length > MAX_TEXT || hasControl(subject)) return { ok: false, error: 'Invalid subject' };
  const body = typeof v.body === 'string' ? v.body.replace(/\r\n?/g, '\n').trim() : '';
  if (body.length > MAX_BODY || hasControl(body.replace(/[\n\t]/g, ''))) {
    return { ok: false, error: 'Invalid message' };
  }
  if (enabled && !body) return { ok: false, error: 'Write the message to send' };
  // Any falsy date (`null`, `""`, `0`, `false`) is no date, as in the old backend.
  const start = v.start || null;
  const end = v.end || null;
  if (
    (start !== null && (typeof start !== 'string' || !isDate(start))) ||
    (end !== null && (typeof end !== 'string' || !isDate(end)))
  ) {
    return { ok: false, error: 'Invalid date' };
  }
  if (start && end && end < start) return { ok: false, error: 'The end date is before the start date' };
  const days = v.days == null || v.days === '' ? VACATION_DAYS.default : Number(v.days);
  if (!Number.isInteger(days) || days < VACATION_DAYS.min || days > VACATION_DAYS.max) {
    return { ok: false, error: `Days must be between ${VACATION_DAYS.min} and ${VACATION_DAYS.max}` };
  }
  const raw = v.addresses ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_ADDRESSES) return { ok: false, error: 'Invalid addresses' };
  const addresses: string[] = [];
  for (const a of raw) {
    const address = oneLine(a);
    if (!address || !EMAIL_RE.test(address)) return { ok: false, error: 'Enter valid addresses' };
    if (!addresses.includes(address)) addresses.push(address);
  }
  return { ok: true, value: { enabled, subject, body, start, end, days, addresses } };
}

/** Rules and reply from a client, in canonical form; `index` points at the rule at fault. */
export function validateFilters(input: unknown): Checked<SieveFilters> {
  const f = input as Record<string, unknown> | null;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return { ok: false, error: 'Invalid filters' };
  const list = f.rules ?? [];
  if (!Array.isArray(list)) return { ok: false, error: 'Rules must be a list' };
  if (list.length > MAX_RULES) return { ok: false, error: `At most ${MAX_RULES} rules` };
  const rules: SieveRule[] = [];
  for (const [index, raw] of list.entries()) {
    const r = validateRule(raw);
    if (!r.ok) return { ...r, index };
    rules.push(r.value);
  }
  if (f.vacation == null) return { ok: true, value: { rules, vacation: null } };
  const vacation = validateVacation(f.vacation);
  if (!vacation.ok) return vacation;
  // a reply that is off and empty is no reply: nothing to keep in the script
  const v = vacation.value;
  return { ok: true, value: { rules, vacation: !v.enabled && !v.body ? null : v } };
}
