// The `system_settings` the sign-in flows read, all stored as text.
import type { Database } from '@plimail/core';

export async function readSettings<K extends string>(
  db: Database,
  keys: readonly K[],
): Promise<Partial<Record<K, string>>> {
  const rows = await db
    .selectFrom('system_settings')
    .select(['key', 'value'])
    .where('key', 'in', keys as readonly string[])
    .execute();
  const out: Partial<Record<K, string>> = {};
  for (const row of rows) out[row.key as K] = row.value;
  return out;
}

export async function readSetting(db: Database, key: string): Promise<string | undefined> {
  return (await readSettings(db, [key]))[key];
}

export async function passwordLoginDisabled(db: Database): Promise<boolean> {
  return (await readSetting(db, 'internal_auth_disabled')) === 'true';
}

/** The sign-in budget: `auth_max_attempts` (1-100, default 10) per `auth_window_minutes` (1-1440, default 15). */
export async function signInBudget(db: Database): Promise<{ max: number; windowMs: number }> {
  const s = await readSettings(db, ['auth_max_attempts', 'auth_window_minutes']);
  const max = Number(s.auth_max_attempts);
  const minutes = Number(s.auth_window_minutes);
  return {
    max: Number.isInteger(max) && max >= 1 && max <= 100 ? max : 10,
    windowMs: (Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes : 15) * 60 * 1000,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `mfa_device_trust` as a duration; 0 for `never`. Absent means 30 days. */
export function deviceTrustMs(setting: string | undefined): number {
  switch (setting ?? '30d') {
    case '7d':
      return 7 * DAY_MS;
    case '30d':
      return 30 * DAY_MS;
    case 'permanent':
      return 365 * DAY_MS;
    default:
      return 0;
  }
}
