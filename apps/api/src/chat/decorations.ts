// The decoration a user wears around their avatar (specs/api/chat-decorations.md, migration 0091_chat_decorations):
// one id per user in `chat_decorations`, chosen freely among the decorations the server has images for, and the
// directory of the organisation (who wears what, and the address an admin gave each member). Every read of `worn`
// goes through `wornOf`, so a decoration whose images left the server is not shown.
import { CHAT_DECORATIONS, type ChatDecorationEntry, type ChatDecorationId } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { availableIds } from './decorationFiles.ts';

/** The `chat_decorations` column a member query selects (`dc` being the table, LEFT JOINed on the user). */
export type DecorationRow = { deco_worn: string | null };

export const decorationColumns = sql`dc.worn AS deco_worn`;

/** The id a row shows: its `worn`, only if the server has its images. */
export function wornOf(r: DecorationRow): ChatDecorationId | null {
  const id = CHAT_DECORATIONS.find((d) => d === r.deco_worn);
  return id && availableIds().has(id) ? id : null;
}

/** Wears `id` (null: none). The caller has checked the id is one the server has. */
export async function wear(db: Database, userId: string, id: ChatDecorationId | null): Promise<void> {
  await sql`
    INSERT INTO chat_decorations (user_id, worn) VALUES (${userId}::uuid, ${id})
    ON CONFLICT (user_id) DO UPDATE SET worn = EXCLUDED.worn, updated_at = NOW()`.execute(db);
}

/** The members of the organisation who wear a decoration the server has, with their address when they have one. */
export async function directoryOf(db: Database, orgId: string): Promise<ChatDecorationEntry[]> {
  const { rows } = await sql<{ user_id: string; worn: string; address: string | null }>`
    SELECT m.user_id, dc.worn, a.address
    FROM chat_org_members m JOIN chat_decorations dc ON dc.user_id = m.user_id AND dc.worn IS NOT NULL
    LEFT JOIN chat_member_addresses a ON a.org_id = m.org_id AND a.user_id = m.user_id
    WHERE m.org_id = ${orgId}::uuid
    ORDER BY m.user_id`.execute(db);
  const out: ChatDecorationEntry[] = [];
  for (const r of rows) {
    const decoration = wornOf({ deco_worn: r.worn });
    if (decoration) out.push({ userId: r.user_id, address: r.address, decoration });
  }
  return out;
}
