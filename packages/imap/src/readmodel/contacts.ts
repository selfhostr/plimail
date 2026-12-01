// Auto-contacts: people who write to the account land in its owner's "Personal" address book,
// marked `is_auto`, so the composer can suggest them. A contact that book already holds for the
// address (typed in, or collected on send) is never touched.

import { randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export type InboundSender = { fromEmail: string; fromName: string; isBulk: boolean | null };

export const AUTO_CONTACT_BOOK = 'Personal';
/** Robots nobody writes back to. */
const ROBOT = /^(noreply|no-reply|donotreply|mailer-daemon|notifications?|bounce[^@]*)@/i;

/** Whether a sender of new inbox mail is worth remembering. */
export function isContactWorthy(s: InboundSender): boolean {
  return !!s.fromEmail && s.isBulk !== true && !ROBOT.test(s.fromEmail);
}

const escapeText = (v: string): string =>
  v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n').replace(/\r/g, '');

/** RFC 6350 folding: lines of at most 75 octets, continuation lines start with a space. */
function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return `${line}\r\n`;
  const out: string[] = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    const limit = out.length === 0 ? 75 : 74;
    if (size + n > limit) {
      out.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += n;
  }
  out.push(cur);
  return `${out.join('\r\n ')}\r\n`;
}

/** The vCard 3.0 the old backend stored for an auto-contact: UID, FN and one EMAIL. */
export function autoContactVCard(uid: string, displayName: string, email: string): string {
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `UID:${escapeText(uid)}`,
    `FN:${escapeText(displayName)}`,
    `EMAIL;TYPE=OTHER:${escapeText(email)}`,
    'END:VCARD',
  ]
    .map(fold)
    .join('');
}

/**
 * Adds the worthy senders the owner of `accountId` has no contact for. Returns how many were
 * added; the address book's sync token moves only then, so CardDAV clients see the change.
 */
export async function collectAutoContacts(
  db: Database,
  accountId: string,
  senders: readonly InboundSender[],
): Promise<number> {
  const byEmail = new Map<string, string>();
  for (const s of senders) {
    if (!isContactWorthy(s)) continue;
    const email = s.fromEmail.toLowerCase();
    if (!byEmail.has(email)) byEmail.set(email, s.fromName.trim() || email);
  }
  if (byEmail.size === 0) return 0;

  return db.transaction().execute(async (tx) => {
    const account = await tx
      .selectFrom('email_accounts')
      .select('user_id')
      .where('id', '=', accountId)
      .executeTakeFirst();
    if (!account) return 0;
    const userId = account.user_id;
    const book = await tx
      .insertInto('address_books')
      .values({ user_id: userId, name: AUTO_CONTACT_BOOK })
      .onConflict((oc) => oc.columns(['user_id', 'name']).doUpdateSet({ updated_at: sql`now()` }))
      .returning('id')
      .executeTakeFirstOrThrow();

    const values = [...byEmail].map(([email, displayName]) => {
      const uid = randomUUID();
      const vcard = autoContactVCard(uid, displayName, email);
      return {
        address_book_id: book.id,
        user_id: userId,
        uid,
        vcard,
        etag: sql<string>`md5(${vcard})`,
        display_name: displayName,
        primary_email: email,
        emails: JSON.stringify([{ value: email, type: 'other', primary: true }]),
        is_auto: true,
      };
    });
    const inserted = await tx
      .insertInto('contacts')
      .values(values)
      .onConflict((oc) =>
        oc.columns(['address_book_id', 'primary_email']).where('primary_email', 'is not', null).doNothing(),
      )
      .returning('id')
      .execute();
    if (inserted.length > 0) {
      await tx
        .updateTable('address_books')
        .set({ sync_token: sql`gen_random_uuid()::text`, updated_at: sql`now()` })
        .where('id', '=', book.id)
        .execute();
    }
    return inserted.length;
  });
}
