// Who may know of whom in the team chat (specs/api/chat.md#external-people, migration 0092_chat_externals). An
// organisation has its members (`chat_org_members`), who all see each other and the external people, and external
// people (`chat_org_people.external`), who see the members too, to write to them, but another external person only when
// they share a conversation or a voice room: two customers do not find out about each other. Knowing someone opens
// none of their teams, rooms or messages.
//
// Two rules keep them apart:
// - an external person has no row in `chat_org_members`: a query over the members, or a route that asks `orgOf`,
//   answers as if they were in no organisation. What is open to them says so by asking `placeOf`;
// - whatever reads people for a caller, or tells people of someone, goes through `knownTo` or `audiencesOf` here.
import type { ChatRole } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';

/** The caller's place in an org. An external person's `role` is an ordinary member's: it is what they are told. */
export type OrgSeat = {
  orgId: string;
  orgName: string;
  role: ChatRole;
  userId: string;
  external: boolean;
};

/** Whose eyes a read is for. */
export type Viewer = Pick<OrgSeat, 'orgId' | 'userId' | 'external'>;

/** The caller's place in their org as one of its members; null for an external person, as for a stranger. */
export async function orgOf(db: Database, userId: string): Promise<OrgSeat | null> {
  const place = await placeOf(db, userId);
  return place && !place.external ? place : null;
}

/** The caller's place in their org, member or external: for the routes that hold an external person to their own. */
export async function placeOf(db: Database, userId: string): Promise<OrgSeat | null> {
  const { rows } = await sql<{
    org_id: string;
    name: string;
    user_id: string;
    external: boolean;
    role: ChatRole | null;
  }>`
    SELECT p.org_id, o.name, p.user_id, p.external, m.role
    FROM chat_org_people p JOIN chat_orgs o ON o.id = p.org_id
    LEFT JOIN chat_org_members m ON m.org_id = p.org_id AND m.user_id = p.user_id
    WHERE p.user_id = ${userId}::uuid`.execute(db);
  const r = rows[0];
  if (!r) return null;
  const external = r.external || r.role === null;
  return {
    orgId: r.org_id,
    orgName: r.name,
    role: external ? 'member' : (r.role as ChatRole),
    userId: r.user_id,
    external,
  };
}

/** `a` and `b` (SQL uuids) are the same person, or in one conversation or one voice room together. */
const together = (a: RawBuilder<unknown>, b: RawBuilder<unknown>) => sql`(${a} = ${b}
  OR EXISTS (SELECT 1 FROM chat_conversation_members ca
    JOIN chat_conversation_members cb ON cb.conversation_id = ca.conversation_id
    WHERE ca.user_id = ${a} AND cb.user_id = ${b})
  OR EXISTS (SELECT 1 FROM chat_room_members ra JOIN chat_room_members rb ON rb.room_id = ra.room_id
    WHERE ra.user_id = ${a} AND rb.user_id = ${b}))`;

/** `who` (an SQL uuid) is a member of the org, not one of its external people. */
const isMember = (orgId: string, who: RawBuilder<unknown>) => sql`EXISTS (SELECT 1 FROM chat_org_members km
  WHERE km.org_id = ${orgId}::uuid AND km.user_id = ${who})`;

/** SQL condition: `who` (a column holding a person of the viewer's org) is the viewer or shares something with them. */
const metBy = (viewer: Viewer, who: string) => together(sql`${viewer.userId}::uuid`, sql.ref(who));

/** SQL condition: the viewer may know that `who` (a column holding a person of their org) exists. */
export const knownTo = (viewer: Viewer, who: string) =>
  viewer.external ? sql`(${isMember(viewer.orgId, sql.ref(who))} OR ${metBy(viewer, who)})` : sql`TRUE`;

async function peopleAmong(
  db: Database,
  viewer: Viewer,
  userIds: readonly string[],
  condition: RawBuilder<unknown>,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const { rows } = await sql<{ user_id: string }>`
    SELECT p.user_id FROM chat_org_people p
    WHERE p.org_id = ${viewer.orgId}::uuid AND p.user_id = ANY(${[...userIds]}::uuid[])
      AND ${condition}`.execute(db);
  return new Set(rows.map((r) => r.user_id));
}

/** The ids among `userIds` of people of the viewer's org that the viewer may know of. */
export const knownIds = (db: Database, viewer: Viewer, userIds: readonly string[]) =>
  peopleAmong(db, viewer, userIds, knownTo(viewer, 'p.user_id'));

/**
 * The ids among `userIds` of people of the viewer's org who are in a team or a voice room with the viewer, or who opened
 * or answered a direct message with them; not the ones the viewer only wrote to. For what an external person learns of
 * a member beyond their chat profile, which opening a conversation by themselves must not give.
 */
export const acquaintedIds = (db: Database, viewer: Viewer, userIds: readonly string[]) =>
  peopleAmong(
    db,
    viewer,
    userIds,
    sql`(p.user_id = ${viewer.userId}::uuid
      OR EXISTS (SELECT 1 FROM chat_conversation_members ca
        JOIN chat_conversation_members cb ON cb.conversation_id = ca.conversation_id AND cb.user_id = p.user_id
        JOIN chat_conversations c ON c.id = ca.conversation_id
        WHERE ca.user_id = ${viewer.userId}::uuid AND (c.kind <> 'direct' OR c.created_by = p.user_id
          OR EXISTS (SELECT 1 FROM chat_messages x
            WHERE x.conversation_id = c.id AND x.author_id = p.user_id)))
      OR EXISTS (SELECT 1 FROM chat_room_members ra JOIN chat_room_members rb ON rb.room_id = ra.room_id
        WHERE ra.user_id = ${viewer.userId}::uuid AND rb.user_id = p.user_id))`,
  );

/**
 * Who may be told of each of these people of the org (`knownTo`, the other way round): every member, and the external
 * people, all of them about a member, those who share something with them about an external person.
 */
export async function audiencesOf(
  db: Database,
  orgId: string,
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  const ids = [...new Set(userIds.map((i) => i.toLowerCase()))];
  if (ids.length === 0) return new Map();
  const members = await orgMemberUserIds(db, orgId);
  const out = new Map(ids.map((id) => [id, [...members]]));
  const { rows } = await sql<{ who: string; user_id: string }>`
    SELECT w.who, p.user_id FROM chat_org_people p CROSS JOIN unnest(${ids}::uuid[]) AS w(who)
    WHERE p.org_id = ${orgId}::uuid AND p.external
      AND (${isMember(orgId, sql`w.who`)} OR ${together(sql`p.user_id`, sql`w.who`)})`.execute(db);
  for (const r of rows) out.get(r.who)?.push(r.user_id);
  return out;
}

/** The members of the org, never its external people. */
export async function orgMemberUserIds(db: Database, orgId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_org_members WHERE org_id = ${orgId}::uuid`.execute(db);
  return rows.map((r) => r.user_id);
}

/** Everyone of the org, external people included: for what is no secret to any of them (its name, its end). */
export async function orgPeopleIds(db: Database, orgId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_org_people WHERE org_id = ${orgId}::uuid`.execute(db);
  return rows.map((r) => r.user_id);
}

/** Only an organisation admin puts an external person in a team or a voice room. */
export class ExternalRefusedError extends Error {}

/**
 * Holds the org as it is until the transaction ends: whoever joins it, leaves it or becomes external waits, and is
 * waited for. Every write below takes its locks in one order, so that two of them never wait for each other: the org,
 * its people, their memberships, the webhooks and bots, then the team or the room itself.
 */
export async function holdOrg(trx: Database, orgId: string): Promise<void> {
  await sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR KEY SHARE`.execute(trx);
}

/** Only a member of the org makes a team, a room or a bot: asked again once the org is held. */
export async function holdMaker(trx: Database, orgId: string, userId: string): Promise<void> {
  await holdOrg(trx, orgId);
  const { rows } = await sql`SELECT 1 FROM chat_org_members
    WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid`.execute(trx);
  if (rows.length === 0) throw new ExternalRefusedError();
}

/**
 * The admins of the org, who are in every team and every voice room with a member list, whoever makes it or changes
 * it (specs/api/chat.md#organisation-admins). Asked once the org is held: nobody becomes one, or stops, until the end.
 */
export async function orgAdminIds(trx: Database, orgId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_org_members WHERE org_id = ${orgId}::uuid AND role = 'admin'`.execute(trx);
  return rows.map((r) => r.user_id);
}

/** An organisation admin is not taken out of a team or a voice room. */
export class AdminStaysError extends Error {}

/**
 * The member list a change asks for, with the admins of the org in it. Refused when it takes out an admin who is
 * `inside`; one who is not in yet (a room that was open to the org) is added without a word.
 */
export function withAdmins(
  ids: readonly string[],
  admins: readonly string[],
  inside: readonly string[],
): string[] {
  const wanted = new Set(ids.map((i) => i.toLowerCase()));
  if (admins.some((a) => inside.includes(a) && !wanted.has(a))) throw new AdminStaysError();
  return [...new Set([...wanted, ...admins])];
}

/** Puts someone who becomes an organisation admin in every team and every closed voice room, everything read. */
export async function enterEverywhere(trx: Database, orgId: string, userId: string): Promise<void> {
  // The rows are held first: a team or a room being deleted at this moment is passed over.
  await sql`INSERT INTO chat_conversation_members (org_id, conversation_id, user_id, last_read_seq)
    SELECT c.org_id, c.id, ${userId}::uuid,
      coalesce((SELECT max(seq) FROM chat_messages x WHERE x.conversation_id = c.id), 0)
    FROM (SELECT id, org_id FROM chat_conversations
      WHERE org_id = ${orgId}::uuid AND kind = 'team' ORDER BY id FOR KEY SHARE) c
    ON CONFLICT (conversation_id, user_id) DO NOTHING`.execute(trx);
  await sql`INSERT INTO chat_room_members (org_id, room_id, user_id)
    SELECT r.org_id, r.id, ${userId}::uuid
    FROM (SELECT id, org_id FROM chat_rooms
      WHERE org_id = ${orgId}::uuid AND access <> 'org' ORDER BY id FOR KEY SHARE) r
    ON CONFLICT (room_id, user_id) DO NOTHING`.execute(trx);
}

/** Holds these people of the org as they are until the transaction ends, and says who is external now. */
export async function holdPeople(
  trx: Database,
  orgId: string,
  userIds: readonly string[],
): Promise<{ user_id: string; external: boolean }[]> {
  if (userIds.length === 0) return [];
  const { rows } = await sql<{ user_id: string; external: boolean }>`
    SELECT user_id, external FROM chat_org_people
    WHERE org_id = ${orgId}::uuid AND user_id = ANY(${[...userIds]}::uuid[])
    ORDER BY user_id FOR SHARE`.execute(trx);
  return rows;
}

/**
 * Holds these people as they are until the transaction ends (someone being made external at this moment is seen as
 * such) and refuses the external ones, unless `allowed` or already in: `present` is asked once they are held, or it
 * would still name someone just taken out. Returns those of the org.
 */
export async function admit(
  trx: Database,
  orgId: string,
  userIds: readonly string[],
  allowed: boolean,
  present: () => Promise<readonly string[]>,
): Promise<string[]> {
  const rows = await holdPeople(trx, orgId, userIds);
  const outside = rows.filter((r) => r.external);
  if (!allowed && outside.length > 0) {
    const inside = new Set(await present());
    if (outside.some((r) => !inside.has(r.user_id))) throw new ExternalRefusedError();
  }
  return rows.map((r) => r.user_id);
}
