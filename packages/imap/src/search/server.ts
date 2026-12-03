// IMAP SEARCH fallback: the server holds every body, Postgres only the ones already fetched. The same
// query, as IMAP search keys, for one folder. Values go to imapflow as strings, never spliced into the
// command: it quotes them, or sends a literal (CHARSET UTF-8) for non-ASCII; control characters were
// already turned into spaces by the parser, so none can end the command line.
//
// Servers compare case-insensitively, but whether "eleve" finds "élève" depends on the server.

import type { ImapFlow, SearchObject } from 'imapflow';
import { type ParsedSearch, type SearchFilter, searchDate } from './query.ts';

export type ServerCriteria = {
  query: SearchObject;
  /**
   * False when part of the query has no IMAP equivalent (`has:attachment`): the server answers a
   * superset, and the caller keeps only the UIDs whose rows match the rest of the query.
   */
  exact: boolean;
};

/** IMAP dates have no time: `after:` is SINCE that day, `before:` BEFORE that day (UTC). */
const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

function filterKey(f: SearchFilter): SearchObject | null | undefined {
  switch (f.key) {
    case 'from':
      return { from: f.value };
    case 'to':
      return { or: [{ to: f.value }, { cc: f.value }] };
    case 'subject':
      return { subject: f.value };
    case 'is':
      if (f.value === 'unread') return { seen: false };
      if (f.value === 'read') return { seen: true };
      if (f.value === 'starred') return { flagged: true };
      return null;
    case 'after':
    case 'before': {
      const at = searchDate(f.value);
      if (!at) return null;
      return f.key === 'after' ? { since: day(at) } : { before: day(at) };
    }
    case 'has':
      // no IMAP search key for "has an attachment"
      return f.value === 'attachment' || f.value === 'attachments' ? undefined : null;
    default:
      // `in:` picks the folder, the caller's business
      return null;
  }
}

/**
 * Every criterion must hold. One object cannot hold two keys of the same name (two words are two TEXT),
 * so several are joined as NOT (OR (NOT a) (NOT b) ...), which is their AND.
 */
function all(keys: SearchObject[]): SearchObject {
  if (keys.length === 1) return keys[0] as SearchObject;
  return { not: { or: keys.map((k) => ({ not: k })) } };
}

/** The query as IMAP search keys, or null when nothing in it can be asked of the server. */
export function serverSearchCriteria(parsed: ParsedSearch): ServerCriteria | null {
  const keys: SearchObject[] = [];
  let exact = true;
  for (const f of parsed.filters) {
    const key = filterKey(f);
    if (key === undefined) {
      exact = false;
      continue;
    }
    if (key) keys.push(f.negate ? { not: key } : key);
  }
  for (const t of parsed.terms) keys.push(t.negate ? { not: { text: t.value } } : { text: t.value });
  // only negations, or nothing: the server would answer (nearly) the whole folder
  if (!keys.some((k) => !('not' in k))) return null;
  return { query: all(keys), exact };
}

/** At most this many UIDs come back from one folder, the newest. */
export const SERVER_SEARCH_MAX_UIDS = 500;

/** UIDs matching `criteria` in `folder`, newest first, at most `max`. */
export async function searchFolderOnServer(
  client: Pick<ImapFlow, 'getMailboxLock' | 'search'>,
  folder: string,
  criteria: ServerCriteria,
  max = SERVER_SEARCH_MAX_UIDS,
): Promise<number[]> {
  const lock = await client.getMailboxLock(folder, { readOnly: true });
  try {
    const uids = await client.search(criteria.query, { uid: true });
    // `false` is a failed SEARCH, not an empty folder
    if (!Array.isArray(uids)) throw new Error(`IMAP SEARCH failed in ${folder}`);
    return uids.sort((a, b) => b - a).slice(0, max);
  } finally {
    lock.release();
  }
}
