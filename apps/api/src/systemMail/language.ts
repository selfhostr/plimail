// The language of what the server writes by itself (its mails, its pages): the person's, as far as the server knows.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { Ctx } from '../routes/helpers.ts';

/** The languages the web is complete in (apps/web/src/i18n/languages.ts); English stands in for the others. */
export const MAIL_LANGUAGES = ['fr', 'en', 'de', 'it'] as const;
export type MailLanguage = (typeof MAIL_LANGUAGES)[number];

const FALLBACK: MailLanguage = 'en';

/** `de`, `de-CH`, `de_CH` are German; null for a language there is no text in. */
function known(tag: unknown): MailLanguage | null {
  if (typeof tag !== 'string') return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return MAIL_LANGUAGES.find((l) => l === base) ?? null;
}

/** The first language of an `Accept-Language` header there is a text in, best first; null when there is none. */
export function acceptedLanguage(header: string | null | undefined): MailLanguage | null {
  const wanted = (header ?? '')
    .slice(0, 500)
    .split(',')
    .map((part, at) => {
      const [tag = '', ...params] = part.split(';');
      const q = params.map((p) => /^\s*q=([\d.]+)\s*$/i.exec(p)?.[1]).find((v) => v !== undefined);
      return { tag, q: q === undefined ? 1 : Number(q) || 0, at };
    })
    .filter((w) => w.q > 0)
    .sort((a, b) => b.q - a.q || a.at - b.at);
  for (const w of wanted) {
    const l = known(w.tag);
    if (l) return l;
  }
  return null;
}

/**
 * The person's language: the one chosen in their settings, else the one of the app they used last, else what the
 * browser asks for (`accept`, only from a request of their own), else the instance's: that of its first
 * administrator who chose one. English when nothing says, or when the choice has no text here. Never throws: a mail
 * in the wrong language beats no mail.
 */
export async function languageOf(
  db: Database,
  userId: string | null,
  accept?: string | null,
): Promise<MailLanguage> {
  try {
    const { rows } = await sql<{ chosen: string | null; device: string | null; instance: string | null }>`
      SELECT (SELECT preferences->>'language' FROM users WHERE id = ${userId}::uuid) AS chosen,
             (SELECT locale FROM push_devices WHERE user_id = ${userId}::uuid ORDER BY updated_at DESC LIMIT 1) AS device,
             (SELECT preferences->>'language' FROM users WHERE is_admin AND preferences->>'language' <> ''
               ORDER BY created_at, id LIMIT 1) AS instance`.execute(db);
    const row = rows[0];
    if (row?.chosen) return known(row.chosen) ?? FALLBACK;
    return known(row?.device) ?? acceptedLanguage(accept) ?? known(row?.instance) ?? FALLBACK;
  } catch {
    return acceptedLanguage(accept) ?? FALLBACK;
  }
}

/** `languageOf` in a request: what its browser asks for counts when it is that person's own, not an administrator's. */
export function requestLanguage(c: Ctx, userId: string | null): Promise<MailLanguage> {
  const actor = c.get('userId') as string | undefined;
  const own = !userId || !actor || actor === userId;
  return languageOf(c.get('deps').db, userId, own ? c.req.header('accept-language') : null);
}
