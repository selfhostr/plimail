// What one backend shows for one message, made comparable: ids and the mailbox's account are
// placeholders, proxy URLs are decoded, dates are one ISO form, the HTML becomes its features.
import { mapStrings } from '../json.ts';
import type { Json } from '../types.ts';
import { digest, featuresJson } from './html.ts';

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** Row fields that name the account or the row, not the message: equal by construction or random. */
export const ROW_IGNORED = ['id', 'account_id', 'account_name', 'account_email', 'account_color'] as const;

/** UUIDs become `<uuid>`; ISO dates become UTC with milliseconds, so `+00:00` and `Z` compare equal. */
export function scrub(v: Json): Json {
  return mapStrings(v, (s) => {
    if (ISO.test(s)) {
      const t = Date.parse(s);
      if (!Number.isNaN(t)) return new Date(t).toISOString();
    }
    return s.replace(UUID, '<uuid>');
  });
}

export function row(r: unknown): Json {
  if (!r || typeof r !== 'object') return (r ?? null) as Json;
  const out: { [k: string]: Json } = {};
  for (const [k, v] of Object.entries(r as Record<string, Json>)) {
    if ((ROW_IGNORED as readonly string[]).includes(k)) continue;
    out[k] = v;
  }
  return scrub(out);
}

/** Line ends, trailing blanks and the final newline do not change what the reader sees. */
export function plainText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .trim();
}

export type Answer = { status: number; body: unknown };

/** One `mail.getBody` answer: the HTML replaced by its features, long texts digested. */
export function body(a: Answer): Json {
  if (a.status !== 200 || !a.body || typeof a.body !== 'object') {
    const err = a.body && typeof a.body === 'object' ? (a.body as { error?: unknown }).error : undefined;
    return { status: a.status, error: typeof err === 'string' ? err : null };
  }
  const b = a.body as Record<string, Json>;
  const out: { [k: string]: Json } = { status: 200 };
  for (const [k, v] of Object.entries(b)) {
    if (k === 'html') out.html = featuresJson(typeof v === 'string' ? v : null);
    else if (k === 'text') out.text = typeof v === 'string' ? digest(plainText(v), 2000) : v;
    else if (k === 'darkCss') out.darkCss = typeof v === 'string' ? digest(v.replace(/\s+/g, ' ').trim()) : v;
    else out[k] = v;
  }
  return scrub(out);
}
