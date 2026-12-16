// The Sieve text of Plimail's own script. Every value is a quoted string with its backslashes and
// quotes escaped, and :matches patterns escape their wildcards, so no user text can change the
// script's structure. The layout is fixed: `parseScript` reads it back and `readScript` compares
// the regenerated text with what the server holds, which is how hand edits are noticed.
import type { SieveAction, SieveCondition, SieveFilters, SieveRule, Vacation } from './model.ts';

export const SCRIPT_HEADER =
  '# Plimail filters. Plimail writes this script and replaces it each time they are saved there.';
export const RULE_PREFIX = '# rule ';
const NL = '\r\n';

export class SieveScriptError extends Error {
  readonly code: 'extension_missing' | 'managed_edited' | 'active_conflict' | 'no_trash' | 'invalid';
  readonly missing: string[];
  /** For `active_conflict`: the user's active script. */
  readonly active: string | null;
  constructor(
    code: SieveScriptError['code'],
    message: string,
    extra: { missing?: string[]; active?: string } = {},
  ) {
    super(message);
    this.name = 'SieveScriptError';
    this.code = code;
    this.missing = extra.missing ?? [];
    this.active = extra.active ?? null;
  }
}

/**
 * A Sieve quoted string (RFC 5228 2.4.2): backslash and double quote escaped, so no user text can
 * end the string. Line breaks may stay inside a quoted string; they are written as CRLF.
 */
export function sieveString(value: string): string {
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `"${escaped.replace(/\r\n|\r|\n/g, '\r\n')}"`;
}

/** `value` as literal text in a :matches pattern (RFC 5228 2.7.1): `*`, `?` and `\` escaped. */
export const matchLiteral = (value: string) => value.replace(/[\\*?]/g, (c) => `\\${c}`);

// How the script is written, from the extensions the server has:
// - `include`: a rule that stops ends with `return`, not `stop`. Once the script is included in the
//   user's own (RFC 6609), `stop` would end the user's script too (3.2), `return` only Plimail's; in
//   a script that is not included, `return` acts as `stop` (3.3);
// - `mailbox`: `fileinto :create`, so a folder that does not exist yet is made (RFC 5490 3.2)
//   rather than the message staying in the inbox;
// - no `vacation`: a reply that is off is left out, since it is not run anyway.
type Style = { ret: boolean; create: boolean; vacation: boolean };

function styleOf(filters: SieveFilters, extensions: readonly string[] | undefined): Style {
  if (!extensions) return { ret: false, create: false, vacation: true };
  const have = new Set(extensions.map((e) => e.toLowerCase()));
  return {
    ret: have.has('include'),
    create: have.has('mailbox'),
    vacation: filters.vacation?.enabled === true || have.has('vacation'),
  };
}

function needed(filters: SieveFilters, style: Style): string[] {
  const need = new Set<string>();
  for (const rule of filters.rules) {
    for (const a of rule.actions) {
      if (a.type === 'fileinto') need.add('fileinto');
      if (a.type === 'fileinto' && style.create) need.add('mailbox');
      if (a.type === 'addflag') need.add('imap4flags');
      if (a.type === 'redirect' && a.copy) need.add('copy');
    }
    if (rule.stop && style.ret) need.add('include');
  }
  const v = style.vacation ? filters.vacation : null;
  if (v) {
    need.add('vacation');
    if (v.start || v.end) {
      need.add('date');
      need.add('relational');
    }
  }
  return [...need].sort();
}

/**
 * The Sieve extensions a script for `filters` requires, sorted. Without `extensions`, the least
 * the script can be written with; with them, what the script written for that server requires
 * (`include` and `mailbox` when the server has them and they are used).
 */
export function requiredExtensions(filters: SieveFilters, extensions?: readonly string[]): string[] {
  return needed(filters, styleOf(filters, extensions));
}

const HEADERS: Record<Exclude<SieveCondition['field'], 'header'>, string> = {
  from: '"from"',
  to: '"to"',
  recipient: '["to", "cc"]',
  subject: '"subject"',
};

// contains: the whole header, so the display name counts too (`not` for not_contains). equals and
// the two :matches forms compare the address alone for from, to and recipient.
function conditionTest(c: SieveCondition): string {
  const header = c.field === 'header' ? sieveString(c.headerName ?? '') : HEADERS[c.field];
  const onAddress = c.field === 'from' || c.field === 'to' || c.field === 'recipient';
  const test = onAddress ? 'address' : 'header';
  switch (c.operator) {
    case 'contains':
      return `header :contains ${header} ${sieveString(c.value)}`;
    case 'not_contains':
      return `not header :contains ${header} ${sieveString(c.value)}`;
    case 'equals':
      return `${test} :is ${header} ${sieveString(c.value)}`;
    case 'starts_with':
      return `${test} :matches ${header} ${sieveString(`${matchLiteral(c.value)}*`)}`;
    case 'ends_with':
      return `${test} :matches ${header} ${sieveString(`*${matchLiteral(c.value)}`)}`;
  }
}

function actionLine(a: SieveAction, style: Style): string {
  switch (a.type) {
    case 'fileinto':
      return `fileinto ${style.create ? ':create ' : ''}${sieveString(a.folder)};`;
    case 'addflag':
      return `addflag ${sieveString(a.flag)};`;
    case 'discard':
      return 'discard;';
    case 'redirect':
      return `redirect ${a.copy ? ':copy ' : ''}${sieveString(a.address)};`;
  }
}

function ruleLines(rule: SieveRule, style: Style): string[] {
  const tests = rule.conditions.map(conditionTest).join(', ');
  const body = rule.actions.map((a) => actionLine(a, style));
  if (rule.stop) body.push(style.ret ? 'return;' : 'stop;');
  return [
    `${RULE_PREFIX}${JSON.stringify(rule.name)}`,
    `if ${rule.logic === 'any' ? 'anyof' : 'allof'} (${tests}) {`,
    ...body.map((l) => `  ${l}`),
    '}',
  ];
}

// Before the rules, so mail a rule files away is still answered; the server itself skips lists,
// bulk mail and senders already answered within `days` (RFC 5230 4.2, 4.5). A reply that is off
// stays in the script behind `false`, so its text is there the next time it is turned on.
function vacationLines(v: Vacation): string[] {
  const args = [`:days ${v.days}`];
  if (v.subject) args.push(`:subject ${sieveString(v.subject)}`);
  if (v.addresses.length) args.push(`:addresses [${v.addresses.map(sieveString).join(', ')}]`);
  const command = `vacation ${args.join(' ')} ${sieveString(v.body)};`;
  const tests: string[] = [];
  if (!v.enabled) tests.push('false');
  if (v.start) tests.push(`currentdate :value "ge" "date" ${sieveString(v.start)}`);
  if (v.end) tests.push(`currentdate :value "le" "date" ${sieveString(v.end)}`);
  if (tests.length === 0) return ['# vacation', command];
  const test = tests.length === 1 ? tests[0] : `allof (${tests.join(', ')})`;
  return ['# vacation', `if ${test} {`, `  ${command}`, '}'];
}

/**
 * Plimail's script for `filters` (already validated), CRLF line ends. Throws `extension_missing`
 * when the server lacks an extension it needs, and `invalid` when one rule redirects more often
 * than the server's `maxRedirects` allows. The server should still CHECKSCRIPT it.
 */
export function generateScript(
  filters: SieveFilters,
  opts: { extensions: readonly string[]; maxRedirects?: number | null },
): string {
  const style = styleOf(filters, opts.extensions);
  const need = needed(filters, style);
  const have = new Set(opts.extensions.map((e) => e.toLowerCase()));
  const missing = need.filter((e) => !have.has(e));
  if (missing.length) {
    throw new SieveScriptError('extension_missing', `The server does not support: ${missing.join(', ')}`, {
      missing,
    });
  }
  const max = opts.maxRedirects;
  if (max != null) {
    // one rule's redirects all run on the same message (RFC 5804 1.7, MAXREDIRECTS)
    const over = filters.rules.find((r) => r.actions.filter((a) => a.type === 'redirect').length > max);
    if (over) {
      throw new SieveScriptError(
        'invalid',
        `The server allows at most ${max} redirects per message; the rule "${over.name}" has more`,
      );
    }
  }
  const lines = [SCRIPT_HEADER];
  if (need.length) lines.push(`require [${need.map(sieveString).join(', ')}];`);
  const vacation = style.vacation ? filters.vacation : null;
  if (vacation) lines.push('', ...vacationLines(vacation));
  for (const rule of filters.rules) lines.push('', ...ruleLines(rule, style));
  return `${lines.join(NL)}${NL}`;
}
