// The link previews of the messages in the database (specs/api/chat.md#link-previews, migration
// 0090_chat_link_previews), and the instance's switch. Every query is bounded by the caller's org, like the rest of
// the chat's storage.
import type { ChatLinkPreview } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { readSetting } from '../auth/settings.ts';
import type { LinkPage } from './linkPages.ts';

/** Row of `system_settings`; absent means on. */
export const LINK_PREVIEWS_SETTING = 'chat_link_previews';

const switchedOn = sql`NOT EXISTS (SELECT 1 FROM system_settings
  WHERE key = ${LINK_PREVIEWS_SETTING} AND value = 'false')`;

export async function linkPreviewsOn(db: Database): Promise<boolean> {
  return (await readSetting(db, LINK_PREVIEWS_SETTING)) !== 'false';
}

export async function setLinkPreviews(db: Database, on: boolean): Promise<void> {
  await sql`INSERT INTO system_settings (key, value, updated_at)
    VALUES (${LINK_PREVIEWS_SETTING}, ${String(on)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`.execute(db);
}

type Row = {
  id: string;
  message_id: string;
  conversation_id: string;
  url: string;
  site_name: string;
  title: string;
  description: string | null;
  video: boolean;
  image_width: number | null;
  image_height: number | null;
};

/** A picture wide enough to be shown across the card; a video's always is. */
const isLarge = (r: { video: boolean; image_width: number; image_height: number }) =>
  r.video || (r.image_width >= 500 && r.image_width >= r.image_height * 1.3);

const view = (r: Row): ChatLinkPreview => ({
  id: r.id,
  url: r.url,
  siteName: r.site_name,
  title: r.title,
  description: r.description,
  video: r.video,
  image:
    r.image_width && r.image_height
      ? {
          src: `/api/chat/conversations/${r.conversation_id}/messages/${r.message_id}/previews/${r.id}/image`,
          width: r.image_width,
          height: r.image_height,
          large: isLarge({ video: r.video, image_width: r.image_width, image_height: r.image_height }),
        }
      : null,
});

/** The previews of these messages, by message id, in the order of their links; none while previews are off. */
export async function previewsOf(
  db: Database,
  orgId: string,
  messageIds: readonly string[],
): Promise<Map<string, ChatLinkPreview[]>> {
  const out = new Map<string, ChatLinkPreview[]>();
  if (messageIds.length === 0) return out;
  const { rows } = await sql<Row>`
    SELECT id, message_id, conversation_id, url, site_name, title, description, video, image_width, image_height
    FROM chat_link_previews
    WHERE org_id = ${orgId}::uuid AND message_id = ANY(${[...messageIds]}::uuid[]) AND NOT removed
      AND ${switchedOn}
    ORDER BY message_id, position, created_at`.execute(db);
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), view(r)]);
  return out;
}

/**
 * Stores what was read for a message, unless it was edited or deleted meanwhile: `linksIn` says which links the text
 * has now (the row is locked), and only those are kept. A preview its author removed stays removed. True when the
 * message shows something new.
 */
export async function savePreviews(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  linksIn: (text: string) => readonly string[],
  pages: ReadonlyMap<string, LinkPage>,
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ body: string }>`SELECT x.body FROM chat_messages x
      WHERE x.id = ${messageId}::uuid AND x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
        AND NOT EXISTS (SELECT 1 FROM chat_message_edits e WHERE e.message_id = x.id AND e.deleted_at IS NOT NULL)
      FOR UPDATE OF x`.execute(trx);
    const row = rows[0];
    if (!row) return false;
    let added = false;
    for (const [position, url] of linksIn(row.body).entries()) {
      const page = pages.get(url);
      if (!page) continue;
      const { rows: stored } = await sql<{ added: boolean }>`
        INSERT INTO chat_link_previews (message_id, org_id, conversation_id, position, url, site_name, title,
          description, video, image_url, image_width, image_height)
        VALUES (${messageId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${position}, ${url}, ${page.siteName},
          ${page.title}, ${page.description}, ${page.video}, ${page.image?.url ?? null},
          ${page.image?.width ?? null}, ${page.image?.height ?? null})
        ON CONFLICT (message_id, url) DO UPDATE SET position = EXCLUDED.position
        RETURNING (xmax = 0) AS added`.execute(trx);
      if (stored[0]?.added) added = true;
    }
    return added;
  });
}

/** Forgets the previews of the links an edited message no longer has (`urls`: the ones it has now). */
export async function dropOtherPreviews(
  db: Database,
  orgId: string,
  messageId: string,
  urls: readonly string[],
): Promise<void> {
  await sql`DELETE FROM chat_link_previews WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid
    AND NOT (url = ANY(${[...urls]}::text[]))`.execute(db);
}

/** Takes a preview off its message for good; false when there is none (or no longer). */
export async function removePreview(
  db: Database,
  orgId: string,
  messageId: string,
  previewId: string,
): Promise<boolean> {
  const { rows } = await sql`UPDATE chat_link_previews SET removed = TRUE
    WHERE id = ${previewId}::uuid AND org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid AND NOT removed
    RETURNING id`.execute(db);
  return rows.length > 0;
}

/** The address of a shown preview's picture, or null. */
export async function previewImageUrl(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  previewId: string,
): Promise<string | null> {
  const { rows } = await sql<{ image_url: string | null }>`SELECT image_url FROM chat_link_previews
    WHERE id = ${previewId}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
      AND message_id = ${messageId}::uuid AND NOT removed AND ${switchedOn}`.execute(db);
  return rows[0]?.image_url ?? null;
}
