// The search box language (specs/api/mail-read.md#searchmessages): operators, quoted values, `-` to
// negate, free words. Shared by the Postgres search and the IMAP SEARCH fallback.

export type SearchOperator = 'from' | 'to' | 'subject' | 'has' | 'is' | 'after' | 'before' | 'in';

export type SearchFilter = { key: SearchOperator; value: string; negate: boolean };
/** A free word, or a quoted phrase matched as a whole. */
export type SearchTerm = { value: string; negate: boolean };
export type ParsedSearch = { filters: SearchFilter[]; terms: SearchTerm[] };

/** Words past this many are ignored, as in the old backend. */
export const MAX_SEARCH_TERMS = 10;

const OPERATOR = /(-?)\b(from|to|subject|has|is|after|before|in):(?:"([^"]*)"|(\S+))/gi;
const PHRASE = /(^|\s)(-?)"([^"]*)"/g;

/**
 * Control characters (CR, LF, NUL...) become spaces and runs of spaces one space, so a value can never
 * end an IMAP command line nor span two fields of the folded search text.
 */
export function cleanSearchValue(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
  return raw.replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim();
}

const length = (s: string) => [...s].length;

export function parseSearchQuery(raw: string): ParsedSearch {
  const filters: SearchFilter[] = [];
  let rest = raw.replace(OPERATOR, (_all, neg: string, key: string, quoted?: string, bare?: string) => {
    const value = cleanSearchValue(quoted ?? bare ?? '').toLowerCase();
    if (value) filters.push({ key: key.toLowerCase() as SearchOperator, value, negate: neg === '-' });
    return ' ';
  });
  const phrases: SearchTerm[] = [];
  rest = rest.replace(PHRASE, (_all, lead: string, neg: string, inner: string) => {
    const value = cleanSearchValue(inner);
    if (value) phrases.push({ value, negate: neg === '-' });
    return lead;
  });
  const words: SearchTerm[] = [];
  for (const token of cleanSearchValue(rest).split(' ')) {
    const negate = token.startsWith('-');
    // a quote left unbalanced is not part of the word
    const word = (negate ? token.slice(1) : token).replace(/^"+|"+$/g, '');
    if (word) words.push({ value: word, negate });
  }
  // The first 10, then the 1-character ones dropped: a single letter matches nearly everything.
  const terms = [...words, ...phrases].slice(0, MAX_SEARCH_TERMS).filter((t) => length(t.value) > 1);
  return { filters, terms };
}

/** `in:` wins over the `folder` parameter; `in:all` is every folder; `in:<name>` matches loosely. */
export function folderScope(
  filters: SearchFilter[],
  folderParam: string | undefined,
): { scope: string | null; fuzzy: boolean } {
  let scope: string | null | undefined;
  let fuzzy = false;
  for (const f of filters) {
    if (f.key !== 'in') continue;
    scope = f.value === 'all' ? null : f.value;
    fuzzy = f.value !== 'all';
  }
  if (scope === undefined) return { scope: folderParam?.trim() || null, fuzzy: false };
  return { scope, fuzzy };
}

/** A date operator's value as an instant, or null when it does not parse (the operator is then ignored). */
export function searchDate(value: string): Date | null {
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t);
}
