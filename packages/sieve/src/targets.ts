// The addresses a script sends mail on to, read from any Sieve text, hand written or not: the arguments of
// `redirect` (with or without tags such as :copy) and the `mailto:` methods of `notify` (RFC 5435). It reads
// tokens only, so a word inside a string or a comment is never taken for a command. A value with a variable
// (`${...}`) is returned as written: the caller cannot tell where it goes, so it counts as a new target.
import { lex, type SieveToken } from './lexer.ts';

function stringsAt(tokens: SieveToken[], from: number): { values: string[]; next: number } {
  const values: string[] = [];
  let i = from;
  const t = tokens[i];
  if (t?.type === 'string') return { values: [t.value], next: i + 1 };
  if (t?.type === 'punct' && t.value === '[') {
    i++;
    while (i < tokens.length) {
      const k = tokens[i] as SieveToken;
      if (k.type === 'string') values.push(k.value);
      else if (k.type === 'punct' && k.value === ']') return { values, next: i + 1 };
      else if (!(k.type === 'punct' && k.value === ',')) break;
      i++;
    }
  }
  return { values, next: i };
}

/** The redirect and notify mailto targets of `src`, trimmed, in order of first appearance, no duplicates. */
export function scriptForwardTargets(src: string): string[] {
  const tokens = lex(src).filter((t) => t.type !== 'comment');
  const out: string[] = [];
  const add = (v: string) => {
    const s = v.trim();
    if (s && !out.includes(s)) out.push(s);
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as SieveToken;
    if (t.type !== 'word') continue;
    const word = t.value.toLowerCase();
    if (word !== 'redirect' && word !== 'notify') continue;
    // to the end of the command: every string argument; tag arguments (:from, :message...) included for notify
    let j = i + 1;
    const found: string[] = [];
    while (j < tokens.length) {
      const k = tokens[j] as SieveToken;
      if (k.type === 'punct' && (k.value === ';' || k.value === '{' || k.value === '}')) break;
      if (k.type === 'string' || (k.type === 'punct' && k.value === '[')) {
        const got = stringsAt(tokens, j);
        found.push(...got.values);
        j = Math.max(got.next, j + 1);
        continue;
      }
      j++;
    }
    if (word === 'redirect') found.forEach(add);
    else
      for (const v of found)
        if (/^mailto:/i.test(v.trim())) add(decodeURIComponent(v.trim().slice(7).split('?')[0] ?? ''));
    i = j;
  }
  return out;
}
