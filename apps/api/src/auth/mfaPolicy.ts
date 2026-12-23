// Whether two-factor is required of a person: `mfa_enforcement = required`, unless an administrator prepares
// their account (`user_mfa_exemptions`, specs/api/admin.md#two-factor-of-one-person). The exemption ends by itself
// when their two-factor turns on: a trigger removes the row (migration 0093), and it is not read once it is on.
// Every reader of `mfa_enforcement` that decides for one person goes through here.
import type { Database } from '@plimail/core';
import { type Kysely, sql } from 'kysely';
import { readSetting } from './settings.ts';

type Tables = { user_mfa_exemptions: { user_id: string; created_at?: Date } };
const tables = (db: Database): Kysely<Tables> => db as unknown as Kysely<Tables>;

export async function mfaExempt(db: Database, userId: string): Promise<boolean> {
  const row = await tables(db)
    .selectFrom('user_mfa_exemptions as e')
    .select('e.user_id')
    .where('e.user_id', '=', userId)
    .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.user_id AND u.totp_enabled)`)
    .executeTakeFirst();
  return row !== undefined;
}

/** `enforcement`: the setting when the caller has read it, else it is read here. */
export async function mfaRequiredOf(
  db: Database,
  userId: string,
  enforcement?: { mfa_enforcement?: string },
): Promise<boolean> {
  const value = enforcement ? enforcement.mfa_enforcement : await readSetting(db, 'mfa_enforcement');
  return value === 'required' && !(await mfaExempt(db, userId));
}

/** `active`: their two-factor is on, nothing to exempt. `gone`: no such person. */
export async function setMfaExempt(
  db: Database,
  userId: string,
  exempt: boolean,
): Promise<'ok' | 'active' | 'gone'> {
  return db.transaction().execute(async (trx) => {
    // The row's lock orders this against the person turning their two-factor on right now.
    const user = await trx
      .selectFrom('users')
      .select('totp_enabled')
      .where('id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
    if (!user) return 'gone';
    if (!exempt) {
      await tables(trx).deleteFrom('user_mfa_exemptions').where('user_id', '=', userId).execute();
      return 'ok';
    }
    if (user.totp_enabled) return 'active';
    await tables(trx)
      .insertInto('user_mfa_exemptions')
      .values({ user_id: userId })
      .onConflict((oc) => oc.doNothing())
      .execute();
    return 'ok';
  });
}
