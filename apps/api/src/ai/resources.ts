// Who the assistant talks with (specs/api/ai.md#what-is-sent-1): the user's name, addresses, folders and calendars, and
// the model it runs on, so that it knows which "I" and which folder are meant without a search.
import type { Database } from '@plimail/core';
import { acceptedCalendarIds } from '../calendar/shares.ts';

/** Folders and calendars named at most: enough to know the words, not an inventory. */
const MAX_FOLDERS = 60;
const MAX_CALENDARS = 30;
const MAX_ACCOUNTS = 20;

export type Resources = {
  name: string | null;
  accounts: Array<{ name: string; address: string; folders: string[] }>;
  calendars: string[];
};

const short = (v: unknown) =>
  String(v ?? '')
    .replace(/[\s<>]+/g, ' ')
    .trim()
    .slice(0, 100);

/** Read for each question, from the user's own rows. */
export async function loadResources(db: Database, userId: string, calendar: boolean): Promise<Resources> {
  const [user, accounts, folders, own, shared] = await Promise.all([
    db.selectFrom('users').select(['display_name', 'username']).where('id', '=', userId).executeTakeFirst(),
    db
      .selectFrom('email_accounts')
      .select(['id', 'name', 'email_address'])
      .where('user_id', '=', userId)
      .where('enabled', '=', true)
      .orderBy('created_at')
      .limit(MAX_ACCOUNTS)
      .execute(),
    db
      .selectFrom('folders as f')
      .innerJoin('email_accounts as a', 'a.id', 'f.account_id')
      .select(['f.account_id', 'f.path'])
      .where('a.user_id', '=', userId)
      .where('a.enabled', '=', true)
      .orderBy('f.path')
      .limit(MAX_FOLDERS)
      .execute(),
    calendar
      ? db
          .selectFrom('calendars')
          .select('name')
          .where('user_id', '=', userId)
          .where('visible', '=', true)
          .where('ignored', '=', false)
          .orderBy('name')
          .limit(MAX_CALENDARS)
          .execute()
      : [],
    calendar ? acceptedCalendarIds(db, userId) : [],
  ]);
  const others = shared.length
    ? await db.selectFrom('calendars').select('name').where('id', 'in', shared).limit(MAX_CALENDARS).execute()
    : [];
  return {
    name: short(user?.display_name) || short(user?.username) || null,
    accounts: accounts.map((a) => ({
      name: short(a.name),
      address: short(a.email_address),
      folders: folders.filter((f) => f.account_id === a.id).map((f) => short(f.path)),
    })),
    calendars: [...own, ...others]
      .map((c) => short(c.name))
      .filter(Boolean)
      .slice(0, MAX_CALENDARS),
  };
}

export function resourcesText(r: Resources): string {
  return [
    ...(r.name ? [`Name: ${r.name}`] : []),
    ...r.accounts.map(
      (a) =>
        `Mail account: ${a.address}${a.name && a.name !== a.address ? ` (${a.name})` : ''}${
          a.folders.length ? `; folders: ${a.folders.join(', ')}` : ''
        }`,
    ),
    ...(r.calendars.length ? [`Calendars: ${r.calendars.join(', ')}`] : []),
  ].join('\n');
}
