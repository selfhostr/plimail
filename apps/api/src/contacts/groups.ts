// Contact groups on Postgres (specs/api/contact-groups.md): a named set of the user's own contacts. Every
// query carries the user id, so a group or a contact of someone else is never read or changed, and nothing
// here deletes from `contacts`. Groups of `source = 'category'` mirror the CATEGORIES of cards a CardDAV
// client pushed: they are listed, never changed here.
import { randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { bumpSyncToken, defaultAddressBook, isUniqueViolation, UUID_RE } from './store.ts';

export const MAX_GROUP_NAME = 100;
export const MAX_GROUPS = 200;
export const MAX_MEMBERS_PER_CALL = 1000;

/** A refusal with its HTTP status and message, mapped by the route. */
export class GroupError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

/** The name as stored: trimmed, inner whitespace collapsed, neither empty nor too long. */
export function cleanGroupName(name: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) throw new GroupError(400, 'A group name is required');
  if (clean.length > MAX_GROUP_NAME) throw new GroupError(400, 'Group name too long');
  return clean;
}

const NOT_FOUND = 'Group not found';

type Owned = { id: string; address_book_id: string; name: string; source: string };

async function owned(db: Database, userId: string, id: string, writable: boolean): Promise<Owned> {
  const group = UUID_RE.test(id)
    ? await db
        .selectFrom('contact_groups')
        .select(['id', 'address_book_id', 'name', 'source'])
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .executeTakeFirst()
    : undefined;
  if (!group) throw new GroupError(404, NOT_FOUND);
  if (writable && group.source !== 'local') {
    throw new GroupError(403, 'This group comes from the address book and is read-only');
  }
  return group;
}

const GROUP_COLUMNS = ['id', 'name', 'source', 'created_at', 'updated_at'] as const;

const ISO = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

const shape = (
  row: { id: string; name: string; source: string; created_at: unknown; updated_at: unknown },
  n: number,
) => ({
  id: row.id,
  name: row.name,
  source: row.source as 'local' | 'category',
  member_count: n,
  created_at: ISO(row.created_at),
  updated_at: ISO(row.updated_at),
});

export async function listGroups(db: Database, userId: string) {
  const rows = await db
    .selectFrom('contact_groups as g')
    .select([
      'g.id',
      'g.name',
      'g.source',
      'g.created_at',
      'g.updated_at',
      sql<string>`(SELECT count(*) FROM contact_group_members m WHERE m.group_id = g.id)`.as('n'),
    ])
    .where('g.user_id', '=', userId)
    .orderBy(sql`lower(g.name)`)
    .execute();
  return rows.map((r) => shape(r, Number(r.n)));
}

export async function getGroup(db: Database, userId: string, id: string) {
  const group = await owned(db, userId, id, false);
  const members = await db
    .selectFrom('contact_group_members as m')
    .innerJoin('contacts as c', 'c.id', 'm.contact_id')
    .select([
      'c.id',
      'c.display_name',
      'c.primary_email',
      sql<boolean>`(c.photo_data IS NOT NULL)`.as('has_contact_photo'),
    ])
    .where('m.group_id', '=', group.id)
    .where('c.user_id', '=', userId)
    .orderBy(sql`lower(coalesce(c.display_name, c.primary_email, ''))`)
    .execute();
  return { id: group.id, name: group.name, source: group.source as 'local' | 'category', members };
}

export async function createGroup(db: Database, userId: string, name: string) {
  const clean = cleanGroupName(name);
  const count = await db
    .selectFrom('contact_groups')
    .select(sql<string>`count(*)`.as('n'))
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();
  if (Number(count.n) >= MAX_GROUPS) throw new GroupError(400, `You can keep at most ${MAX_GROUPS} groups`);
  const bookId = await defaultAddressBook(db, userId);
  try {
    const row = await db
      .insertInto('contact_groups')
      .values({ user_id: userId, address_book_id: bookId, uid: randomUUID(), name: clean })
      .returning([...GROUP_COLUMNS])
      .executeTakeFirstOrThrow();
    await bumpSyncToken(db, bookId);
    return shape(row, 0);
  } catch (err) {
    throw isUniqueViolation(err) ? new GroupError(409, 'A group with that name already exists') : err;
  }
}

export async function renameGroup(db: Database, userId: string, id: string, name: string) {
  const clean = cleanGroupName(name);
  const group = await owned(db, userId, id, true);
  try {
    const row = await db
      .updateTable('contact_groups')
      .set({ name: clean, updated_at: sql`now()` })
      .where('id', '=', group.id)
      .where('user_id', '=', userId)
      .returning([...GROUP_COLUMNS])
      .executeTakeFirstOrThrow();
    await bumpSyncToken(db, group.address_book_id);
    const n = await db
      .selectFrom('contact_group_members')
      .select(sql<string>`count(*)`.as('n'))
      .where('group_id', '=', group.id)
      .executeTakeFirstOrThrow();
    return shape(row, Number(n.n));
  } catch (err) {
    throw isUniqueViolation(err) ? new GroupError(409, 'A group with that name already exists') : err;
  }
}

/** Deletes the group and, through the foreign key, its memberships. Never the contacts. */
export async function deleteGroup(db: Database, userId: string, id: string): Promise<void> {
  const group = await owned(db, userId, id, true);
  await db.deleteFrom('contact_groups').where('id', '=', group.id).where('user_id', '=', userId).execute();
  await bumpSyncToken(db, group.address_book_id);
}

/** Adds contacts. One id that is not the user's contact refuses the whole call, so nothing is half added. */
export async function addMembers(db: Database, userId: string, id: string, contactIds: string[]) {
  if (contactIds.length === 0 || contactIds.length > MAX_MEMBERS_PER_CALL) {
    throw new GroupError(400, `contactIds must hold 1 to ${MAX_MEMBERS_PER_CALL} ids`);
  }
  const group = await owned(db, userId, id, true);
  const ids = [...new Set(contactIds)];
  if (!ids.every((c) => UUID_RE.test(c))) throw new GroupError(404, 'Contact not found');
  const mine = await db
    .selectFrom('contacts')
    .select('id')
    .where('user_id', '=', userId)
    .where('id', 'in', ids)
    .execute();
  if (mine.length !== ids.length) throw new GroupError(404, 'Contact not found');
  await db
    .insertInto('contact_group_members')
    .values(ids.map((contact_id) => ({ group_id: group.id, contact_id })))
    .onConflict((oc) => oc.doNothing())
    .execute();
  await db.updateTable('contact_groups').set({ updated_at: sql`now()` }).where('id', '=', group.id).execute();
  await bumpSyncToken(db, group.address_book_id);
  return getGroup(db, userId, group.id);
}

export async function removeMember(db: Database, userId: string, id: string, contactId: string) {
  const group = await owned(db, userId, id, true);
  if (UUID_RE.test(contactId)) {
    await db
      .deleteFrom('contact_group_members')
      .where('group_id', '=', group.id)
      .where('contact_id', '=', contactId)
      .execute();
  }
  await db.updateTable('contact_groups').set({ updated_at: sql`now()` }).where('id', '=', group.id).execute();
  await bumpSyncToken(db, group.address_book_id);
}

const likeOf = (q: string): string => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** The composer's autocomplete: groups whose name matches, with the members that have an address. */
export async function suggestGroups(db: Database, userId: string, q: string) {
  const groups = await db
    .selectFrom('contact_groups')
    .select(['id', 'name'])
    .where('user_id', '=', userId)
    .where('name', 'ilike', likeOf(q))
    .orderBy(sql`lower(name)`)
    .limit(5)
    .execute();
  if (groups.length === 0) return [];
  const members = await db
    .selectFrom('contact_group_members as m')
    .innerJoin('contacts as c', 'c.id', 'm.contact_id')
    .select(['m.group_id', 'c.display_name', 'c.primary_email'])
    .where(
      'm.group_id',
      'in',
      groups.map((g) => g.id),
    )
    .where('c.user_id', '=', userId)
    .where('c.primary_email', 'is not', null)
    .where('c.primary_email', '<>', '')
    .orderBy(sql`lower(coalesce(c.display_name, c.primary_email))`)
    .execute();
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    members: members
      .filter((m) => m.group_id === g.id)
      .map((m) => ({ name: m.display_name, email: m.primary_email as string })),
  }));
}
