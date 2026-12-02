// What the field proposes while typing: operators for the word being typed, contacts for a `from:` / `to:` value
// or a bare name, and recent searches. Pure, so the choices are tested without a browser.
import { tokenize } from './query.ts';

export const OPERATORS = [
  'from:',
  'to:',
  'subject:',
  'has:attachment',
  'is:unread',
  'is:starred',
  'in:',
  'after:',
  'before:',
] as const;

/** The text split before its last word: what comes first (kept as is) and the word being typed. */
export function splitLast(text: string): { head: string; token: string } {
  if (/\s$/.test(text) || text === '') return { head: text, token: '' };
  const last = tokenize(text).at(-1) ?? '';
  return { head: text.slice(0, text.length - last.length), token: last };
}

/** The text with its last word replaced; a value operator keeps the caret right after the colon. */
export function replaceLast(text: string, replacement: string): string {
  const { head } = splitLast(text);
  return `${head}${replacement}${replacement.endsWith(':') ? '' : ' '}`;
}

export function operatorChoices(text: string): string[] {
  const { token } = splitLast(text);
  if (!token || /[:"]/.test(token) || token.startsWith('-')) return [];
  const t = token.toLowerCase();
  return OPERATORS.filter((o) => o.startsWith(t) && o !== t);
}

/** A name to look contacts up by, and the operator the pick should write. `null` when nothing to look up. */
export function contactLookup(text: string): { op: 'from' | 'to'; term: string } | null {
  const { token } = splitLast(text);
  const m = /^(from|to):"?([^"]*)$/i.exec(token);
  if (m?.[1] && (m[2] ?? '').length >= 2)
    return { op: m[1].toLowerCase() as 'from' | 'to', term: m[2] as string };
  if (m) return null;
  if (token.length >= 2 && !/[:"]/.test(token) && !token.startsWith('-')) return { op: 'from', term: token };
  return null;
}

/** `from:name@host` for a contact; a name goes first when there is one, for the reader. */
export function contactToken(op: 'from' | 'to', email: string): string {
  return `${op}:${email}`;
}

export function recentChoices(text: string, recent: readonly string[]): string[] {
  const t = text.trim().toLowerCase();
  return recent.filter((r) => r.toLowerCase() !== t && r.toLowerCase().startsWith(t)).slice(0, 5);
}
