// Reads Plimail's own script back into rules and a reply. Only the forms `generateScript` writes
// are understood; anything else is a hand edit. `readScript` also regenerates the script from what
// it read and compares the text, so an edit the parser happens to accept (a reordered tag, extra
// spaces, a comment) still counts as one.

import { type FilterRule, validateFilterRules } from './filterRules.ts';
import { generateScript, RULE_PREFIX, requiredExtensions } from './generate.ts';
import { lex, type SieveToken } from './lexer.ts';
import {
  type ConditionField,
  type Operator,
  type SieveAction,
  type SieveCondition,
  type SieveFilters,
  type SieveRule,
  type Vacation,
  validateFilters,
} from './model.ts';

class ParseError extends Error {}

type Test =
  | { kind: 'allof' | 'anyof'; tests: Test[] }
  | { kind: 'not'; test: Test }
  | { kind: 'false' }
  | { kind: 'header' | 'address'; match: string; headers: string[]; keys: string[] }
  | { kind: 'size'; relation: string; limit: string }
  | { kind: 'currentdate'; relation: string; part: string; key: string };

type Command =
  | { kind: 'if'; test: Test; body: Command[]; name: string | null }
  | { kind: 'action'; word: string; tags: string[]; args: Array<string | string[] | number> };

class Parser {
  private i = 0;
  private readonly tokens: SieveToken[];
  private readonly src: string;
  constructor(src: string) {
    this.src = src;
    this.tokens = lex(src);
  }

  private peek(): SieveToken | undefined {
    while (this.tokens[this.i]?.type === 'comment') this.i++;
    return this.tokens[this.i];
  }
  private next(): SieveToken {
    const t = this.peek();
    if (!t) throw new ParseError('unexpected end');
    this.i++;
    return t;
  }
  private punct(value: string): void {
    const t = this.next();
    if (t.type !== 'punct' || t.value !== value) throw new ParseError(`expected ${value}`);
  }
  private isPunct(value: string): boolean {
    const t = this.peek();
    return t?.type === 'punct' && t.value === value;
  }
  private string(): string {
    const t = this.next();
    if (t.type !== 'string') throw new ParseError('expected a string');
    return t.value;
  }
  private stringList(): string[] {
    if (!this.isPunct('[')) return [this.string()];
    this.next();
    const out = [this.string()];
    while (this.isPunct(',')) {
      this.next();
      out.push(this.string());
    }
    this.punct(']');
    return out;
  }
  // the `# rule "..."` comment right before the token at `index`
  private ruleName(index: number): string | null {
    const t = this.tokens[index - 1];
    if (t?.type !== 'comment') return null;
    const text = this.src.slice(t.start, t.end).replace(/\r?\n$/, '');
    if (!text.startsWith(RULE_PREFIX)) return null;
    try {
      const name = JSON.parse(text.slice(RULE_PREFIX.length));
      return typeof name === 'string' ? name : null;
    } catch {
      return null;
    }
  }

  private test(): Test {
    const t = this.next();
    if (t.type !== 'word') throw new ParseError('expected a test');
    const word = t.value.toLowerCase();
    if (word === 'allof' || word === 'anyof') {
      this.punct('(');
      const tests = [this.test()];
      while (this.isPunct(',')) {
        this.next();
        tests.push(this.test());
      }
      this.punct(')');
      return { kind: word, tests };
    }
    if (word === 'not') return { kind: 'not', test: this.test() };
    if (word === 'false') return { kind: 'false' };
    if (word === 'header' || word === 'address') {
      const match = this.tag();
      return { kind: word, match, headers: this.stringList(), keys: this.stringList() };
    }
    if (word === 'size') {
      const relation = this.tag();
      const t = this.next();
      if (t.type !== 'word' || !/^\d+[KMG]?$/i.test(t.value)) throw new ParseError('expected a size');
      return { kind: 'size', relation, limit: t.value };
    }
    if (word === 'currentdate') {
      if (this.tag() !== ':value') throw new ParseError('expected :value');
      return { kind: 'currentdate', relation: this.string(), part: this.string(), key: this.string() };
    }
    throw new ParseError(`unknown test ${word}`);
  }
  private tag(): string {
    const t = this.next();
    if (t.type !== 'word' || !t.value.startsWith(':')) throw new ParseError('expected a tag');
    return t.value.toLowerCase();
  }

  private command(): Command {
    const t = this.next();
    if (t.type !== 'word') throw new ParseError('expected a command');
    const word = t.value.toLowerCase();
    if (word === 'if') {
      const name = this.ruleName(this.i - 1);
      const test = this.test();
      this.punct('{');
      const body: Command[] = [];
      while (!this.isPunct('}')) body.push(this.command());
      this.punct('}');
      return { kind: 'if', test, body, name };
    }
    const tags: string[] = [];
    const args: Array<string | string[] | number> = [];
    while (!this.isPunct(';')) {
      const a = this.peek();
      if (a?.type === 'word' && a.value.startsWith(':')) tags.push(this.tag());
      else if (a?.type === 'word' && /^\d+$/.test(a.value)) {
        this.next();
        args.push(Number(a.value));
      } else args.push(this.isPunct('[') ? this.stringList() : this.string());
    }
    this.punct(';');
    return { kind: 'action', word, tags, args };
  }

  commands(): Command[] {
    const out: Command[] = [];
    while (this.peek()) out.push(this.command());
    return out;
  }
}

const FIELD_OF: Record<string, ConditionField> = {
  from: 'from',
  to: 'to',
  'to,cc': 'recipient',
  subject: 'subject',
};

// a :matches key back to literal text: one unescaped `*`, first or last, the rest escaped
function unmatch(key: string): { value: string; operator: Operator } {
  let value = '';
  const stars: number[] = [];
  for (let i = 0; i < key.length; i++) {
    const c = key[i] as string;
    if (c === '\\') value += key[++i] ?? '';
    else if (c === '?') throw new ParseError('unsupported pattern');
    else if (c === '*') stars.push(i);
    else value += c;
  }
  if (stars.length === 1 && stars[0] === 0 && key.length > 1) return { value, operator: 'ends_with' };
  if (stars.length === 1 && stars[0] === key.length - 1 && key.length > 1)
    return { value, operator: 'starts_with' };
  throw new ParseError('unsupported pattern');
}

function toCondition(test: Test): SieveCondition {
  if (test.kind === 'size') {
    if (test.relation !== ':over' && test.relation !== ':under') throw new ParseError('unsupported size');
    return { field: 'size', operator: test.relation === ':over' ? 'over' : 'under', value: test.limit };
  }
  let t: Test = test;
  let negated = false;
  if (t.kind === 'not') {
    negated = true;
    t = t.test;
  }
  if ((t.kind !== 'header' && t.kind !== 'address') || t.keys.length !== 1)
    throw new ParseError('unsupported condition');
  const headers = t.headers.map((h) => h.toLowerCase()).join(',');
  const known = FIELD_OF[headers];
  const key = t.keys[0] as string;
  let operator: Operator;
  let value = key;
  if (t.match === ':contains') operator = negated ? 'not_contains' : 'contains';
  else if (negated) throw new ParseError('unsupported condition');
  else if (t.match === ':is') operator = 'equals';
  else if (t.match === ':matches') ({ value, operator } = unmatch(key));
  else throw new ParseError('unsupported match');
  if (known) return { field: known, operator, value };
  if (t.headers.length !== 1) throw new ParseError('unsupported header list');
  return { field: 'header', operator, value, headerName: t.headers[0] };
}

function toAction(c: Command): SieveAction {
  if (c.kind !== 'action') throw new ParseError('nested if');
  const [arg] = c.args;
  const one = c.args.length === 1 && typeof arg === 'string' ? arg : null;
  if (c.word === 'discard' && c.args.length === 0 && c.tags.length === 0) return { type: 'discard' };
  if (one !== null && c.tags.length === 0 && c.word === 'fileinto') return { type: 'fileinto', folder: one };
  if (one !== null && c.tags.length === 0 && c.word === 'addflag') return { type: 'addflag', flag: one };
  if (one !== null && c.word === 'redirect' && c.tags.every((t) => t === ':copy'))
    return { type: 'redirect', address: one, copy: c.tags.length > 0 };
  throw new ParseError(`unsupported action ${c.word}`);
}

// `fileinto :flags [...] "folder"`: the folder action, and the flags it sets
function scopedFileinto(c: Command): { folder: string; flags: string[] } | null {
  if (c.kind !== 'action' || c.word !== 'fileinto' || c.tags.length !== 1 || c.tags[0] !== ':flags')
    return null;
  const [list, folder, more] = c.args;
  if (more !== undefined || typeof folder !== 'string' || !Array.isArray(list))
    throw new ParseError('bad fileinto');
  return { folder, flags: list };
}

function toRule(c: Command & { kind: 'if' }): SieveRule {
  let test: Test = c.test;
  // a rule that is off: `allof (false, allof|anyof (...))`; no condition is ever `false`
  const [first, inner, more] = test.kind === 'allof' ? test.tests : [];
  const off = first?.kind === 'false' && (inner?.kind === 'allof' || inner?.kind === 'anyof') && !more;
  if (off && inner) test = inner;
  if (test.kind !== 'allof' && test.kind !== 'anyof') throw new ParseError('unsupported rule test');
  const body = [...c.body];
  const last = body.at(-1);
  const stop = last?.kind === 'action' && last.word === 'stop' && last.args.length === 0;
  if (stop) body.pop();
  // every fileinto of a rule carries the same :flags, and then there is no addflag of its own
  let flags: string[] | null = null;
  const actions: SieveAction[] = [];
  for (const b of body) {
    const scoped = scopedFileinto(b);
    if (!scoped) {
      actions.push(toAction(b));
      continue;
    }
    if (flags !== null && flags.join('\n') !== scoped.flags.join('\n')) throw new ParseError('mixed :flags');
    flags = scoped.flags;
    actions.push({ type: 'fileinto', folder: scoped.folder });
  }
  if (flags !== null) {
    if (flags.length === 0 || actions.some((a) => a.type === 'addflag')) throw new ParseError('bad :flags');
    actions.unshift(...flags.map((flag) => ({ type: 'addflag' as const, flag })));
  }
  return {
    name: c.name ?? '',
    logic: test.kind === 'anyof' ? 'any' : 'all',
    conditions: test.tests.map(toCondition),
    actions,
    stop,
    ...(off ? { enabled: false as const } : {}),
  };
}

function toVacation(c: Command, tests: Test[]): Vacation {
  if (c.kind !== 'action' || c.word !== 'vacation') throw new ParseError('expected vacation');
  const v: Vacation = {
    enabled: true,
    subject: '',
    body: '',
    start: null,
    end: null,
    days: 7,
    addresses: [],
  };
  const args = [...c.args];
  for (const tag of c.tags) {
    const value = args.shift();
    if (tag === ':days' && typeof value === 'number') v.days = value;
    else if (tag === ':subject' && typeof value === 'string') v.subject = value;
    else if (tag === ':addresses') v.addresses = Array.isArray(value) ? value : [String(value)];
    else throw new ParseError(`unsupported vacation tag ${tag}`);
  }
  const [body] = args;
  if (args.length !== 1 || typeof body !== 'string') throw new ParseError('vacation needs its text');
  v.body = body.replace(/\r\n/g, '\n');
  for (const t of tests) {
    if (t.kind === 'false') v.enabled = false;
    else if (t.kind === 'currentdate' && t.part === 'date' && t.relation === 'ge') v.start = t.key;
    else if (t.kind === 'currentdate' && t.part === 'date' && t.relation === 'le') v.end = t.key;
    else throw new ParseError('unsupported vacation condition');
  }
  return v;
}

/** Rules and reply of a script in Plimail's format. Throws on anything else. */
export function parseScript(src: string): SieveFilters {
  const rules: SieveRule[] = [];
  let vacation: Vacation | null = null;
  for (const c of new Parser(src).commands()) {
    if (c.kind === 'action' && c.word === 'require') continue;
    if (c.kind === 'action' && c.word === 'vacation' && !vacation && !rules.length) {
      vacation = toVacation(c, []);
      continue;
    }
    if (c.kind !== 'if') throw new ParseError(`unexpected ${c.word}`);
    const only = c.body.length === 1 ? c.body[0] : undefined;
    if (
      c.name === null &&
      only?.kind === 'action' &&
      only.word === 'vacation' &&
      !vacation &&
      !rules.length
    ) {
      const tests = c.test.kind === 'allof' ? c.test.tests : [c.test];
      vacation = toVacation(only, tests);
      continue;
    }
    rules.push(toRule(c));
  }
  const checked = validateFilters({ rules, vacation });
  if (!checked.ok) throw new ParseError(checked.error);
  return checked.value;
}

export type ScriptStatus = 'absent' | 'managed' | 'edited' | 'legacy';

export type ScriptRead = {
  /**
   * `absent`: no script. `managed`: exactly what Plimail wrote. `edited`: changed by hand since
   * (saving needs `force`; `filters` is set when it still reads as rules). `legacy`: written by the
   * old backend; `legacyRules` holds its rules in the old form and saving replaces it.
   */
  status: ScriptStatus;
  filters: SieveFilters | null;
  legacyRules?: FilterRule[];
};

const LEGACY_META = '# plimail-meta: ';

// The old backend's script: one `# plimail-meta: <base64 JSON>` line with its rules and reply.
function readLegacy(src: string): ScriptRead | null {
  const line = src.split(/\r?\n/).find((l) => l.startsWith(LEGACY_META));
  if (!line) return null;
  try {
    const meta = JSON.parse(Buffer.from(line.slice(LEGACY_META.length).trim(), 'base64').toString('utf8'));
    if (meta?.v !== 1) return null;
    const rules = validateFilterRules(meta.rules);
    const checked = validateFilters({ rules: [], vacation: meta.vacation ?? null });
    if (!rules.ok || !checked.ok) return null;
    return { status: 'legacy', filters: checked.value, legacyRules: rules.value };
  } catch {
    return null;
  }
}

/** What Plimail's script on the server holds; `null` when there is none. */
export function readScript(src: string | null): ScriptRead {
  if (src === null) return { status: 'absent', filters: null };
  let filters: SieveFilters;
  try {
    filters = parseScript(src);
  } catch {
    return readLegacy(src) ?? { status: 'edited', filters: null };
  }
  const again = generateScript(filters, { extensions: requiredExtensions(filters) });
  return { status: again === src ? 'managed' : 'edited', filters };
}
