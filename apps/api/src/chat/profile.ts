// The chat photo of an organisation member (specs/api/chat-profile.md, migration 0076_chat_profile): a square
// JPEG already resized, kept per user while they are in an organisation (the row goes with the membership).
// Every read is bounded by the people its reader may know of (chat/people.ts): any other photo does not exist.
import { createHash } from 'node:crypto';
import type { ChatProfile, WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { type DetailsRow, detailsColumns, detailsOf } from './details.ts';
import { audiencesOf, knownTo, placeOf, type Viewer } from './people.ts';

export const photoUrl = (userId: string, etag: string): string =>
  `/api/chat/photos/${userId}?v=${encodeURIComponent(etag)}`;

/** The version of a photo: part of its SHA-256 (its ETag and the `v` of its URL). */
export const photoEtag = (image: Uint8Array): string =>
  createHash('sha256').update(image).digest('base64url').slice(0, 22);

/** One profile per person of the org the viewer may know of. */
export async function listProfiles(db: Database, viewer: Viewer): Promise<ChatProfile[]> {
  const { rows } = await sql<ProfileRow>`
    SELECT m.user_id, p.etag, ${detailsColumns}
    FROM chat_org_people m LEFT JOIN chat_profile_photos p ON p.user_id = m.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = m.user_id
    LEFT JOIN chat_decorations dc ON dc.user_id = m.user_id
    WHERE m.org_id = ${viewer.orgId}::uuid AND ${knownTo(viewer, 'm.user_id')}
    ORDER BY m.user_id`.execute(db);
  return rows.map(profileOf);
}

type ProfileRow = { user_id: string; etag: string | null } & DetailsRow;

const profileOf = (r: ProfileRow): ChatProfile => ({
  userId: r.user_id,
  photoUrl: r.etag ? photoUrl(r.user_id, r.etag) : null,
  ...detailsOf(r),
});

/** The profile of one member; null when they are in no organisation. */
export async function ownProfile(db: Database, userId: string): Promise<ChatProfile | null> {
  const { rows } = await sql<ProfileRow>`
    SELECT m.user_id, p.etag, ${detailsColumns}
    FROM chat_org_people m LEFT JOIN chat_profile_photos p ON p.user_id = m.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = m.user_id
    LEFT JOIN chat_decorations dc ON dc.user_id = m.user_id
    WHERE m.user_id = ${userId}::uuid`.execute(db);
  return rows[0] ? profileOf(rows[0]) : null;
}

/** Sets or replaces the photo of a member; false when they are no longer in an organisation. */
export async function setPhoto(db: Database, userId: string, image: Uint8Array): Promise<ChatProfile | null> {
  const etag = photoEtag(image);
  const { rows } = await sql<{ user_id: string }>`
    INSERT INTO chat_profile_photos (user_id, image, etag)
    SELECT m.user_id, ${Buffer.from(image)}, ${etag} FROM chat_org_people m WHERE m.user_id = ${userId}::uuid
    ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, etag = EXCLUDED.etag, updated_at = NOW()
    RETURNING user_id`.execute(db);
  return rows.length > 0 ? { userId, photoUrl: photoUrl(userId, etag) } : null;
}

/** Removes the photo of a user; whether there was one. */
export async function deletePhoto(db: Database, userId: string): Promise<boolean> {
  const r = await sql`DELETE FROM chat_profile_photos WHERE user_id = ${userId}::uuid`.execute(db);
  return Number(r.numAffectedRows ?? 0) > 0;
}

/** The photo of `userId` when the viewer may know of them, else null. */
export async function photoFor(
  db: Database,
  viewer: Viewer,
  userId: string,
): Promise<{ image: Uint8Array; etag: string } | null> {
  const { rows } = await sql<{ image: Uint8Array; etag: string }>`
    SELECT p.image, p.etag
    FROM chat_profile_photos p JOIN chat_org_people m ON m.user_id = p.user_id
    WHERE m.org_id = ${viewer.orgId}::uuid AND p.user_id = ${userId}::uuid
      AND ${knownTo(viewer, 'm.user_id')}`.execute(db);
  const r = rows[0];
  return r ? { image: new Uint8Array(r.image), etag: r.etag } : null;
}

/**
 * Tells whoever may know of `userId` in their organisation that their name or chat photo changed (`profile`). Never
 * fails the caller: a user in no organisation is nobody to tell, a failure is only logged.
 */
export async function tellProfile(
  deps: {
    db: Database;
    hub: { send(userId: string, event: WsServerEvent): void };
    log: Pick<Logger, 'warn'>;
  },
  userId: string,
): Promise<void> {
  try {
    const seat = await placeOf(deps.db, userId);
    if (!seat) return;
    const told = (await audiencesOf(deps.db, seat.orgId, [seat.userId])).get(seat.userId) ?? [];
    const event: WsServerEvent = { type: 'chat', kind: 'profile', userId };
    for (const id of told) deps.hub.send(id, event);
  } catch (err) {
    deps.log.warn({ err }, 'chat profile event not sent');
  }
}
