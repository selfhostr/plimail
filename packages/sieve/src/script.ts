// The part of a Sieve script (RFC 5228) that Plimail edits: simple rules (when the sender, the
// subject or a recipient contains a text, file into a folder, mark read, move to Trash or
// redirect) and the out-of-office reply (RFC 5230 vacation). A server runs one active script, so
// both live in one section of it, between `# BEGIN PLIMAIL` and `# END PLIMAIL`. Everything
// outside that section is the user's and is kept byte for byte.
//
// The section carries the rules and reply as base64 JSON, so the editor can show them again, and a
// hash of itself: a section edited by hand no longer matches and is only replaced when the caller
// says the user agreed. Scripts written by the old backend (one `# plimail-meta:` line, the whole
// script generated, its header saying hand edits are replaced) are read and replaced whole.
import { createHash } from 'node:crypto';
import { lex, preludeEnd } from './lexer.ts';

export const RULE_FIELDS = ['from', 'subject', 'recipient'] as const;
export const RULE_ACTIONS = ['move', 'markRead', 'delete', 'redirect'] as const;
export type RuleField = (typeof RULE_FIELDS)[number];
export type RuleAction = (typeof RULE_ACTIONS)[number];

export type SieveRule = {
  field: RuleField;
  contains: string;
  action: RuleAction;
  /** For `move`: the mailbox path. */
  folder?: string;
  /** For `redirect`: the address. */
  address?: string;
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

export type ManagedState = { rules: SieveRule[]; vacation: Vacation | null };

export const MAX_RULES = 100;
export const VACATION_DAYS = { min: 1, max: 30, default: 7 } as const;
const MAX_TEXT = 200;
const MAX_BODY = 4000;
const MAX_ADDRESSES = 20;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string; index?: number };

const EMAIL_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;
// C0, DEL, C1 and the Unicode line separators: none belongs in a one-line field
function hasControl(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) return true;
  }
  return false;
}

function oneLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s && s.length <= MAX_TEXT && !hasControl(s) ? s : null;
}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

/** Rules from a client, in canonical form. */
export function validateRules(input: unknown): Checked<SieveRule[]> {
  if (!Array.isArray(input)) return { ok: false, error: 'Rules must be a list' };
  if (input.length > MAX_RULES) return { ok: false, error: `At most ${MAX_RULES} rules` };
  const rules: SieveRule[] = [];
  for (const [index, raw] of input.entries()) {
    const r = raw as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return { ok: false, error: 'Invalid rule', index };
    if (!isOneOf(RULE_FIELDS, r.field)) return { ok: false, error: 'Unknown field', index };
    if (!isOneOf(RULE_ACTIONS, r.action)) return { ok: false, error: 'Unknown action', index };
    const contains = oneLine(r.contains);
    if (!contains) return { ok: false, error: 'Each rule needs the text to look for', index };
    const rule: SieveRule = { field: r.field, contains, action: r.action };
    if (r.action === 'move') {
      const folder = oneLine(r.folder);
      if (!folder) return { ok: false, error: 'Choose a folder', index };
      rule.folder = folder;
    } else if (r.action === 'redirect') {
      const address = oneLine(r.address);
      if (!address || !EMAIL_RE.test(address))
        return { ok: false, error: 'Enter a valid address to redirect to', index };
      rule.address = address;
    }
    rules.push(rule);
  }
  return { ok: true, value: rules };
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
  const start = v.start == null || v.start === '' ? null : v.start;
  const end = v.end == null || v.end === '' ? null : v.end;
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

/** The Sieve extensions `state` needs, sorted. */
export function requiredExtensions(state: ManagedState): string[] {
  const need = new Set<string>();
  for (const r of state.rules) {
    if (r.action === 'move' || r.action === 'delete') need.add('fileinto');
    if (r.action === 'markRead') need.add('imap4flags');
  }
  const v = state.vacation;
  if (v?.enabled) {
    need.add('vacation');
    if (v.start || v.end) {
      need.add('date');
      need.add('relational');
    }
  }
  return [...need].sort();
}

/**
 * A Sieve quoted string (RFC 5228 2.4.2): backslash and double quote escaped, so no user text can
 * end the string. Line breaks may stay inside a quoted string; they are written as CRLF.
 */
export function sieveString(value: string): string {
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `"${escaped.replace(/\r\n|\r|\n/g, '\r\n')}"`;
}

export class SieveScriptError extends Error {
  readonly code: 'extension_missing' | 'no_trash' | 'managed_edited' | 'managed_broken';
  readonly missing: string[];
  constructor(code: SieveScriptError['code'], message: string, missing: string[] = []) {
    super(message);
    this.name = 'SieveScriptError';
    this.code = code;
    this.missing = missing;
  }
}

const HEADERS: Record<RuleField, string> = {
  from: '"from"',
  subject: '"subject"',
  recipient: '["to", "cc"]',
};

function ruleLines(rule: SieveRule, trashFolder: string | null): string[] {
  let actions: string[];
  if (rule.action === 'move') actions = [`fileinto ${sieveString(rule.folder ?? '')};`, 'stop;'];
  else if (rule.action === 'markRead') actions = ['addflag "\\\\Seen";'];
  // "delete" files into Trash: a rule that matches more than meant must not destroy unseen mail
  else if (rule.action === 'delete') actions = [`fileinto ${sieveString(trashFolder ?? '')};`, 'stop;'];
  else actions = [`redirect ${sieveString(rule.address ?? '')};`, 'stop;'];
  return [
    `if header :contains ${HEADERS[rule.field]} ${sieveString(rule.contains)} {`,
    ...actions.map((a) => `  ${a}`),
    '}',
  ];
}

// Before the rules, so mail a rule files away is still answered. The server itself skips lists,
// bulk mail and senders already answered within `days` (RFC 5230 4.2, 4.5).
function vacationLines(v: Vacation): string[] {
  const args = [`:days ${v.days}`];
  if (v.subject) args.push(`:subject ${sieveString(v.subject)}`);
  if (v.addresses.length) args.push(`:addresses [${v.addresses.map(sieveString).join(', ')}]`);
  const command = `vacation ${args.join(' ')} ${sieveString(v.body)};`;
  const tests: string[] = [];
  if (v.start) tests.push(`currentdate :value "ge" "date" ${sieveString(v.start)}`);
  if (v.end) tests.push(`currentdate :value "le" "date" ${sieveString(v.end)}`);
  if (tests.length === 0) return [command];
  const test = tests.length === 1 ? tests[0] : `allof (${tests.join(', ')})`;
  return [`if ${test} {`, `  ${command}`, '}'];
}

const BEGIN = '# BEGIN PLIMAIL';
const END = '# END PLIMAIL';
const META = '# plimail-meta: ';

const sectionHash = (inner: string) =>
  createHash('sha256').update(inner.replace(/\r\n/g, '\n'), 'utf8').digest('hex').slice(0, 32);

/** The managed section for `state`, CRLF line ends, ending with a line break. */
export function buildSection(
  state: ManagedState,
  opts: { extensions: readonly string[]; trashFolder?: string | null },
): string {
  const need = requiredExtensions(state);
  const have = new Set(opts.extensions.map((e) => e.toLowerCase()));
  const missing = need.filter((e) => !have.has(e));
  if (missing.length) {
    throw new SieveScriptError(
      'extension_missing',
      `The server does not support: ${missing.join(', ')}`,
      missing,
    );
  }
  const trash = opts.trashFolder ?? null;
  if (state.rules.some((r) => r.action === 'delete') && !trash) {
    throw new SieveScriptError('no_trash', 'No Trash folder to delete into');
  }
  const meta = Buffer.from(
    JSON.stringify({ v: 2, rules: state.rules, vacation: state.vacation }),
    'utf8',
  ).toString('base64');
  const inner = [
    '# Written by Plimail (Settings > Server filters, Out of office): edits made here by hand',
    '# are replaced, after a confirmation, the next time they are saved there.',
    `${META}${meta}`,
  ];
  if (need.length) inner.push(`require [${need.map(sieveString).join(', ')}];`);
  if (state.vacation?.enabled) inner.push(...vacationLines(state.vacation));
  for (const rule of state.rules) inner.push(...ruleLines(rule, trash));
  const innerText = `${inner.join('\r\n')}\r\n`;
  return `${BEGIN} ${sectionHash(innerText)}\r\n${innerText}${END}\r\n`;
}

export type ManagedStatus = 'absent' | 'managed' | 'edited' | 'legacy' | 'broken';

export type ManagedRead = {
  /**
   * `absent`: no Plimail section. `managed`: intact. `edited`: changed by hand since Plimail wrote
   * it (writing needs `force`). `legacy`: a whole script by the old backend (replaced whole).
   * `broken`: a BEGIN without its END; Plimail will not write until it is fixed by hand.
   */
  status: ManagedStatus;
  /** What the section carries, when it can be read (also for `edited`, to prefill the editor). */
  state: ManagedState | null;
  /** Offsets of the section in the script (end exclusive); the whole script for `legacy`. */
  range: [number, number] | null;
};

function decodeMeta(b64: string, version: 1 | 2): ManagedState | null {
  try {
    const meta = JSON.parse(Buffer.from(b64.trim(), 'base64').toString('utf8'));
    if (!meta || meta.v !== version) return null;
    const rules = validateRules(meta.rules);
    if (!rules.ok) return null;
    if (meta.vacation == null) return { rules: rules.value, vacation: null };
    const vacation = validateVacation(meta.vacation);
    return vacation.ok ? { rules: rules.value, vacation: vacation.value } : null;
  } catch {
    return null;
  }
}

const commentText = (src: string, start: number, end: number) => src.slice(start, end).replace(/\r?\n$/, '');

/** Finds and checks Plimail's section of `script`. Markers inside strings are ignored. */
export function readManaged(script: string | null): ManagedRead {
  if (!script) return { status: 'absent', state: null, range: null };
  const tokens = lex(script);
  const marker = (text: string, prefix: string) => text === prefix || text.startsWith(`${prefix} `);
  const begin = tokens.find(
    (t) => t.type === 'comment' && t.lineStart && marker(commentText(script, t.start, t.end), BEGIN),
  );
  if (!begin) {
    const legacy = tokens.find(
      (t) => t.type === 'comment' && t.lineStart && commentText(script, t.start, t.end).startsWith(META),
    );
    if (!legacy) return { status: 'absent', state: null, range: null };
    const state = decodeMeta(commentText(script, legacy.start, legacy.end).slice(META.length), 1);
    return state
      ? { status: 'legacy', state, range: [0, script.length] }
      : { status: 'absent', state: null, range: null };
  }
  const end = tokens.find(
    (t) =>
      t.type === 'comment' &&
      t.lineStart &&
      t.start > begin.start &&
      commentText(script, t.start, t.end) === END,
  );
  if (!end) return { status: 'broken', state: null, range: null };
  const inner = script.slice(begin.end, end.start);
  const stored = commentText(script, begin.start, begin.end).slice(BEGIN.length).trim();
  const metaLine = inner.split(/\r?\n/).find((l) => l.startsWith(META));
  const state = metaLine ? decodeMeta(metaLine.slice(META.length), 2) : null;
  const intact = state !== null && stored === sectionHash(inner);
  return { status: intact ? 'managed' : 'edited', state, range: [begin.start, end.end] };
}

/**
 * `script` (null when there is none yet) with Plimail's section set to `state`; an empty state
 * removes the section. Text outside the section is kept as it is. A new section goes after the
 * script's leading `require` commands, so Plimail's rules run before the user's own.
 * Throws `managed_edited` for a section edited by hand unless `force`, and `managed_broken` always
 * for a BEGIN without its END. The server should still CHECKSCRIPT the result before storing it.
 */
export function writeManaged(
  script: string | null,
  state: ManagedState,
  opts: { extensions: readonly string[]; trashFolder?: string | null; force?: boolean },
): string {
  const current = readManaged(script);
  if (current.status === 'broken') {
    throw new SieveScriptError(
      'managed_broken',
      'The script has a "# BEGIN PLIMAIL" line without "# END PLIMAIL"; fix it in the script editor',
    );
  }
  if (current.status === 'edited' && !opts.force) {
    throw new SieveScriptError('managed_edited', "Plimail's part of the script was edited by hand");
  }
  const empty = state.rules.length === 0 && state.vacation === null;
  const section = empty ? '' : buildSection(state, opts);
  const src = script ?? '';
  if (current.range) return src.slice(0, current.range[0]) + section + src.slice(current.range[1]);
  if (empty) return src;
  const at = preludeEnd(src);
  const before = src.slice(0, at);
  const after = src.slice(at);
  const sep = before === '' || before.endsWith('\n') ? '' : '\r\n';
  return `${before}${sep}${section}${after}`;
}
