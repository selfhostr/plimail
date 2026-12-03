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

/** The Sieve extensions a script for `filters` requires, sorted. */
export function requiredExtensions(filters: SieveFilters): string[] {
  const need = new Set<string>();
  for (const rule of filters.rules) {
    for (const a of rule.actions) {
      if (a.type === 'fileinto') need.add('fileinto');
      if (a.type === 'addflag') need.add('imap4flags');
      if (a.type === 'redirect' && a.copy) need.add('copy');
    }
  }
  const v = filters.vacation;
  if (v) {
    need.add('vacation');
    if (v.start || v.end) {
      need.add('date');
      need.add('relational');
    }
  }
  return [...need].sort();
}

const HEADERS: Record<Exclude<SieveCondition['field'], 'header' | 'size'>, string> = {
  from: '"from"',
  to: '"to"',
  recipient: '["to", "cc"]',
  subject: '"subject"',
};

// contains: the whole header, so the display name counts too (`not` for not_contains). equals and
// the two :matches forms compare the address alone for from, to and recipient.
function conditionTest(c: SieveCondition): string {
  // a canonical size is digits and an optional unit: a number token, never a string
  if (c.field === 'size') return `size :${c.operator === 'under' ? 'under' : 'over'} ${c.value}`;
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
    default:
      throw new SieveScriptError('invalid', `Operator ${c.operator} needs a size condition`);
  }
}

function actionLine(a: SieveAction): string {
  switch (a.type) {
    case 'fileinto':
      return `fileinto ${sieveString(a.folder)};`;
    case 'addflag':
      return `addflag ${sieveString(a.flag)};`;
    case 'discard':
      return 'discard;';
    case 'redirect':
      return `redirect ${a.copy ? ':copy ' : ''}${sieveString(a.address)};`;
  }
}

// A rule that is off keeps its conditions and actions behind `false`, so it still compiles and its
// text is there when it is turned on again: `if allof (false, allof (...))`.
// A rule that files and flags sets the flags on each filed copy only (`fileinto :flags`, RFC 5232 5): a global
// `addflag` would also flag what later rules file and the message kept in INBOX.
function ruleLines(rule: SieveRule): string[] {
  const tests = `${rule.logic === 'any' ? 'anyof' : 'allof'} (${rule.conditions.map(conditionTest).join(', ')})`;
  const flags = rule.actions.flatMap((a) => (a.type === 'addflag' ? [a.flag] : []));
  const scoped = flags.length > 0 && rule.actions.some((a) => a.type === 'fileinto');
  const body = scoped
    ? rule.actions.flatMap((a) =>
        a.type === 'addflag'
          ? []
          : a.type === 'fileinto'
            ? [`fileinto :flags [${flags.map(sieveString).join(', ')}] ${sieveString(a.folder)};`]
            : [actionLine(a)],
      )
    : rule.actions.map(actionLine);
  if (rule.stop) body.push('stop;');
  return [
    `${RULE_PREFIX}${JSON.stringify(rule.name)}`,
    `if ${rule.enabled === false ? `allof (false, ${tests})` : tests} {`,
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
 * when the server lacks an extension it needs. The server should still CHECKSCRIPT it.
 */
export function generateScript(filters: SieveFilters, opts: { extensions: readonly string[] }): string {
  const need = requiredExtensions(filters);
  const have = new Set(opts.extensions.map((e) => e.toLowerCase()));
  const missing = need.filter((e) => !have.has(e));
  if (missing.length) {
    throw new SieveScriptError('extension_missing', `The server does not support: ${missing.join(', ')}`, {
      missing,
    });
  }
  const lines = [SCRIPT_HEADER];
  if (need.length) lines.push(`require [${need.map(sieveString).join(', ')}];`);
  if (filters.vacation) lines.push('', ...vacationLines(filters.vacation));
  for (const rule of filters.rules) lines.push('', ...ruleLines(rule));
  return `${lines.join(NL)}${NL}`;
}
