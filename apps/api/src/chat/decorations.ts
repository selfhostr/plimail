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

/** Someone else of the organisation wears the decoration (`holder`: their user id, if it could be read). */
export class DecorationTakenError extends Error {
  readonly holder: string | null;
  constructor(holder: string | null) {
    super('decoration_taken');
    this.holder = holder;
  }
}

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

/**
 * Wears `id` (null: none). The caller has checked the id is one the server has. A decoration is unique in an
 * organisation: the unique index on (organisation, decoration) lets one writer through and refuses the other with
 * `DecorationTakenError`, the former decoration of the refused one staying as it was (a single statement). Whoever
 * wore `id` before is never displaced.
 */
export async function wear(db: Database, userId: string, id: ChatDecorationId | null): Promise<void> {
  try {
    await sql`
      INSERT INTO chat_decorations (user_id, worn) VALUES (${userId}::uuid, ${id})
      ON CONFLICT (user_id) DO UPDATE SET worn = EXCLUDED.worn, updated_at = NOW()`.execute(db);
  } catch (err) {
    if (!isUniqueViolation(err) || id === null) throw err;
    const { rows } = await sql<{ user_id: string }>`
      SELECT dc.user_id FROM chat_decorations dc
      JOIN chat_org_people me ON me.user_id = ${userId}::uuid AND me.org_id = dc.org_id
      WHERE dc.worn = ${id} AND dc.user_id <> ${userId}::uuid`.execute(db);
    throw new DecorationTakenError(rows[0]?.user_id ?? null);
  }
}

/** Every decoration worn in the viewer's organisation, whoever wears it (the wearers they cannot know of included). */
export async function takenIn(db: Database, orgId: string): Promise<ChatDecorationId[]> {
  const { rows } = await sql<{ worn: string }>`
    SELECT DISTINCT worn FROM chat_decorations WHERE org_id = ${orgId}::uuid AND worn IS NOT NULL`.execute(
    db,
  );
  return CHAT_DECORATIONS.filter((id) => availableIds().has(id) && rows.some((r) => r.worn === id));
}

/**
 * The people of the viewer's organisation who wear a decoration the server has, with the address an admin gave them. An
 * external person gets only the people they know of (chat/people.ts `knownTo`), like the profiles, and no address but
 * their own.
 */
export async function directoryOf(db: Database, viewer: Viewer): Promise<ChatDecorationEntry[]> {
  const { rows } = await sql<{ user_id: string; worn: string; address: string | null }>`
    SELECT p.user_id, dc.worn,
      CASE WHEN NOT ${viewer.external}::boolean OR p.user_id = ${viewer.userId}::uuid THEN a.address END AS address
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
