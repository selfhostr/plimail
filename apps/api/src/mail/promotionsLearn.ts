// What a move made by the person says about the Promotions folder (specs/api/promotions.md#by-hand): a mail put there
// teaches its sender, a mail brought back to the inbox is never filed again. Apart from promotions.ts, which needs the
// moves of actions.ts.
import type { Database } from '@plimail/core';
import { promotionsAccount, rememberFiledByHand, rememberReturned, type SenderPlace } from '@plimail/imap';
import { sql } from 'kysely';
import type { OwnedMessage } from './store.ts';

export const senderAddress = (row: Pick<OwnedMessage, 'from_email'>): string | null => {
  const address = (row.from_email ?? '').trim().toLowerCase();
  return address && address.length <= 320 ? address : null;
};

const messageIds = (rows: readonly OwnedMessage[]) =>
  rows.flatMap((r) => (r.message_id ? [r.message_id] : []));

/** The place the person wants for a sender; the one before is kept for « Annuler ». */
export async function setSenderPlace(
  db: Database,
  userId: string,
  addresses: readonly string[],
  place: SenderPlace,
): Promise<void> {
  const list = [...new Set(addresses)].sort();
  if (list.length === 0) return;
  await sql`INSERT INTO promotion_senders AS s (user_id, address, place)
    SELECT ${userId}::uuid, x, ${place} FROM unnest(${list}::text[]) AS x
    ON CONFLICT (user_id, address) DO UPDATE
      SET place = excluded.place, previous_place = s.place, updated_at = now()
      WHERE s.place <> excluded.place`.execute(db);
}

/**
 * Called before the person's own move of rows of one account to `folder`: the memory is written first, so no sync can
 * file a mail again in between. The function it gives back is called with the rows the server moved.
 */
export async function notePersonalMove(
  db: Database,
  userId: string,
  accountId: string,
  rows: readonly OwnedMessage[],
  folder: string,
): Promise<(moved: readonly OwnedMessage[]) => Promise<void>> {
  const nothing = async () => {};
  const setting = await promotionsAccount(db, accountId, false);
  if (!setting?.folder || setting.mode !== 'on') return nothing;
  if (folder === setting.folder) {
    const coming = rows.filter((r) => r.folder !== folder);
    await rememberFiledByHand(db, accountId, messageIds(coming));
    const ids = new Set(coming.map((r) => r.id));
    return (moved) =>
      setSenderPlace(
        db,
        userId,
        moved.filter((r) => ids.has(r.id)).flatMap((r) => senderAddress(r) ?? []),
        'promotions',
      );
  }
  // From any folder: a mail the person brings to the inbox belongs there.
  if (folder === 'INBOX') await rememberReturned(db, accountId, messageIds(rows));
  return nothing;
}
