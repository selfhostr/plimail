// The decoration a user wears around their avatar (specs/api/chat-decorations.md, migration 0091_chat_decorations):
// one id per user in `chat_decorations`, chosen freely among the decorations the server has images for, and the
// directory of the organisation (who wears what, and the address an admin gave each member). Every read of `worn`
// goes through `wornOf`, so a decoration whose images left the server is not shown.
import { CHAT_DECORATIONS, type ChatDecorationEntry, type ChatDecorationId } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { availableIds } from './decorationFiles.ts';
import { knownTo, type Viewer } from './people.ts';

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

/**
 * The people of the viewer's organisation who wear a decoration the server has, with the address an admin gave them. An
 * external person gets only the people they know of (chat/people.ts `knownTo`), like the profiles.
 */
export async function directoryOf(db: Database, viewer: Viewer): Promise<ChatDecorationEntry[]> {
  const { rows } = await sql<{ user_id: string; worn: string; address: string | null }>`
    SELECT p.user_id, dc.worn, a.address
    FROM chat_org_people p JOIN chat_decorations dc ON dc.user_id = p.user_id AND dc.worn IS NOT NULL
    LEFT JOIN chat_member_addresses a ON a.org_id = p.org_id AND a.user_id = p.user_id
    WHERE p.org_id = ${viewer.orgId}::uuid AND ${knownTo(viewer, 'p.user_id')}
    ORDER BY p.user_id`.execute(db);
  const out: ChatDecorationEntry[] = [];
  for (const r of rows) {
    const decoration = wornOf({ deco_worn: r.worn });
    if (decoration) out.push({ userId: r.user_id, address: r.address, decoration });
  }
  return out;
}
