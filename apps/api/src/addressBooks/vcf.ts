// Export and import of a whole address book as one .vcf file (specs/api/address-books.md#addressbooksexportcontacts,
// #addressbooksimportcontacts). Export reads the synced cards; import writes each card to the CardDAV server
// with `If-None-Match: *`, one at a time, then stores it as a route write does.
import { createHash } from 'node:crypto';
import {
  CarddavConflictError,
  type CarddavCredentials,
  CarddavError,
  type Contact,
  parseVCard,
  serializeVCard,
} from '@plimail/carddav';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { CarddavApi } from './clients.ts';
import { hasContent } from './contact.ts';
import { type BookRow, tables, upsertCard } from './store.ts';

/** Cards one import writes at most. */
export const IMPORT_MAX_CARDS = 1000;
/** The largest card an import takes, in characters (a card with a large photo); a larger one is skipped. */
export const IMPORT_CARD_MAX = 1024 * 1024;
/** Server failures in a row after which an import stops: the server is down, the rest count as failed. */
export const IMPORT_FAILURES_IN_A_ROW = 3;

/** The file name of an export: the book's name, ASCII-safe for `filename`, as is for `filename*`. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
const UNSAFE_NAME = /[\x00-\x1f\x7f/\\:*?"<>|]+/g;

export function exportFilename(
  name: string,
  ext = 'vcf',
  fallback = 'contacts',
): { ascii: string; utf8: string } {
  const base = name
    .replace(UNSAFE_NAME, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '')
    .trim()
    .slice(0, 100);
  const utf8 = `${base || fallback}.${ext}`;
  const ascii =
    utf8
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^A-Za-z0-9._ -]+/g, '_')
      .replace(/^[._ ]+/, '') || `${fallback}.${ext}`;
  return { ascii, utf8 };
}

/** Every readable card of the book as one vCard 3.0 document, sorted by name. */
export async function exportBook(
  db: Database,
  userId: string,
  book: Pick<BookRow, 'id' | 'name'>,
): Promise<{ text: string; filename: { ascii: string; utf8: string } }> {
  const rows = await tables(db)
    .selectFrom('carddav_cards')
    .select(['vcard'])
    .where('book_id', '=', book.id)
    .where('user_id', '=', userId)
    .where(sql<boolean>`NOT (summary ? 'invalid')`)
    .orderBy(sql`lower(summary->>'formattedName')`)
    .orderBy('id')
    .execute();
  const cards: string[] = [];
  for (const row of rows) {
    try {
      // Written again as 3.0: the model's fields are converted, other properties are copied as they are.
      cards.push(serializeVCard({ ...parseVCard(row.vcard), version: '3.0' }));
    } catch {
      // An unreadable card is left out, as from the lists.
    }
  }
  return { text: cards.join(''), filename: exportFilename(book.name) };
}

/**
 * A UUID (version 5 layout) from the SHA-256 of the book id and the card's text, line endings and trailing
 * blanks normalized: the same card in the same book always gets the same UID.
 */
export function stableUid(bookId: string, block: string): string {
  const text = block
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .trim();
  const h = createHash('sha256').update(`${bookId}\n${text}`).digest('hex');
  const variant = ((Number.parseInt(h[16] as string, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const BEGIN_LINE = /^BEGIN:VCARD[ \t]*$/i;
const END_LINE = /^END:VCARD[ \t]*$/i;

/**
 * The `BEGIN:VCARD` ... `END:VCARD` blocks of a file, each as its own text, in one pass over the lines (a
 * `BEGIN` inside an open block is part of it). Stops after `limit` blocks, so a caller that refuses more than
 * N cards passes N + 1 and never walks the rest of a large file.
 */
export function splitCards(vcf: string, limit = Number.POSITIVE_INFINITY): string[] {
  const out: string[] = [];
  let start = -1;
  let pos = 0;
  // The next `\n` and `\r` at or after `pos`, searched again only once passed: each is found once.
  let nextLf = -2;
  let nextCr = -2;
  while (out.length < limit) {
    if (nextLf !== -1 && nextLf < pos) nextLf = vcf.indexOf('\n', pos);
    if (nextCr !== -1 && nextCr < pos) nextCr = vcf.indexOf('\r', pos);
    const end = Math.min(nextLf < 0 ? vcf.length : nextLf, nextCr < 0 ? vcf.length : nextCr);
    // Only a short line can be a delimiter: a long one (a photo) is walked past, never copied.
    if (end - pos < 32) {
      const line = vcf.slice(pos, end);
      if (start < 0) {
        if (BEGIN_LINE.test(line)) start = pos;
      } else if (END_LINE.test(line)) {
        out.push(vcf.slice(start, end === nextCr && nextLf === end + 1 ? end + 1 : end));
        start = -1;
      }
    }
    if (end >= vcf.length) break;
    pos = end === nextCr && nextLf === end + 1 ? end + 2 : end + 1;
  }
  return out;
}

export type ImportResult =
  | { error: string }
  | { imported: number; skipped: number; failed: number; lastError: unknown };

type ImportDeps = {
  db: Database;
  client: Pick<CarddavApi, 'createCard'>;
  userId: string;
  book: Pick<BookRow, 'id' | 'url'>;
  creds: CarddavCredentials;
};

/**
 * Writes the cards of `vcf` into the book. Skipped: a card that does not parse, has nothing to show, is
 * larger than IMPORT_CARD_MAX, or has a UID the book (or an earlier card of the file) already holds, or that
 * the server already has (412). A card without a UID gets one derived from the book and the card's text, so
 * importing the same file again (after a proxy timeout, say) skips it instead of creating it twice. Each card is written again by the vCard
 * model (unknown properties kept verbatim), at its own version.
 */
export async function importCards(deps: ImportDeps, vcf: string): Promise<ImportResult> {
  const blocks = splitCards(vcf, IMPORT_MAX_CARDS + 1);
  if (!blocks.length) return { error: 'This file has no vCard' };
  if (blocks.length > IMPORT_MAX_CARDS) return { error: `At most ${IMPORT_MAX_CARDS} contacts per import` };

  const held = await tables(deps.db)
    .selectFrom('carddav_cards')
    .select(sql<string | null>`summary->>'uid'`.as('uid'))
    .where('book_id', '=', deps.book.id)
    .where('user_id', '=', deps.userId)
    .execute();
  const uids = new Set(held.map((r) => r.uid).filter((u): u is string => !!u));

  let imported = 0;
  let skipped = 0;
  let failed = 0;
  let inARow = 0;
  let lastError: unknown = null;
  for (const [i, block] of blocks.entries()) {
    if (inARow >= IMPORT_FAILURES_IN_A_ROW) {
      failed += blocks.length - i;
      break;
    }
    let contact: Contact;
    try {
      contact = parseVCard(block);
    } catch {
      skipped++;
      continue;
    }
    if (block.length > IMPORT_CARD_MAX || !hasContent(contact)) {
      skipped++;
      continue;
    }
    const uid = contact.uid ?? stableUid(deps.book.id, block);
    if (uids.has(uid)) {
      skipped++;
      continue;
    }
    uids.add(uid);
    const vcard = serializeVCard({ ...contact, uid });
    try {
      const saved = await deps.client.createCard(deps.book.url, vcard, deps.creds, { uid });
      await upsertCard(deps.db, {
        bookId: deps.book.id,
        userId: deps.userId,
        href: saved.url,
        etag: saved.etag,
        vcard,
      });
      imported++;
      inARow = 0;
    } catch (err) {
      if (err instanceof CarddavConflictError) {
        skipped++;
        continue;
      }
      if (!(err instanceof CarddavError)) throw err;
      failed++;
      inARow++;
      lastError = err;
    }
  }
  return { imported, skipped, failed, lastError };
}
