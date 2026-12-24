import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { emptyDb } from '../testing.ts';
import { acceptedLanguage, languageOf } from './language.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.pool.query('DELETE FROM users');
});

async function user(o: { language?: string; device?: string; admin?: boolean } = {}): Promise<string> {
  const { rows } = await t.pool.query(
    "INSERT INTO users (username, password_hash, is_admin, preferences) VALUES ($1, 'x', $2, $3) RETURNING id",
    [randomUUID(), o.admin ?? false, JSON.stringify(o.language ? { language: o.language } : {})],
  );
  const id = rows[0].id as string;
  if (o.device)
    await t.pool.query(
      `INSERT INTO push_devices (user_id, platform, endpoint, p256dh, auth, app_version, locale)
       VALUES ($1, 'android', $2, 'k', 'a', '1', $3)`,
      [id, `https://push.example/${id}`, o.device],
    );
  return id;
}

it('reads Accept-Language by preference, and skips what there is no text in', () => {
  expect(acceptedLanguage('de-CH,de;q=0.9,en;q=0.8')).toBe('de');
  expect(acceptedLanguage('en;q=0.5, it;q=0.9')).toBe('it');
  expect(acceptedLanguage('es-ES,es;q=0.9,fr;q=0.4')).toBe('fr');
  expect(acceptedLanguage('fr;q=0, en')).toBe('en');
  for (const none of ['es', '*', '', ';;,,q=', null, undefined]) expect(acceptedLanguage(none)).toBeNull();
});

it('takes the choice of the person, then their app, then their browser, then the instance, then English', async () => {
  const db = t.db;
  expect(await languageOf(db, await user())).toBe('en');
  await user({ admin: true, language: 'it' });
  expect(await languageOf(db, await user())).toBe('it');
  expect(await languageOf(db, null)).toBe('it');
  expect(await languageOf(db, await user(), 'fr')).toBe('fr');
  expect(await languageOf(db, await user({ device: 'de_CH' }), 'fr')).toBe('de');
  expect(await languageOf(db, await user({ device: 'de', language: 'fr' }), 'it')).toBe('fr');
  // chosen, but without a text: English, not another person's language
  expect(await languageOf(db, await user({ language: 'es' }), 'fr')).toBe('en');
});

it('never throws: a mail in English beats no mail', async () => {
  expect(await languageOf(emptyDb(), randomUUID(), 'de')).toBe('de');
  expect(await languageOf(t.db, 'not-a-uuid')).toBe('en');
});
