// The TOTP replay guard on a real schema (PGlite, or the server in PLIMAIL_TEST_DATABASE_URL, where the
// concurrent case runs on separate connections): a code is accepted once, and no code of an earlier step after
// it, now that the steps either side of the current one are accepted.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { newTotpSecret, setTotpLastStep, useTotpCode } from './totp.ts';

let t: TestDb;
let db: Database;

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
});

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await sql`TRUNCATE users CASCADE`.execute(db);
});

const NOW = 1_796_132_490_000; // the first millisecond of a step
const STEP = NOW / 30_000;
const codeAt = (secret: string, step: number) => generate({ secret, epoch: step * 30 });

async function user(name = 'ann'): Promise<string> {
  const row = await db
    .insertInto('users')
    .values({ username: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const lastStep = async (id: string) =>
  (await t.pool.query('SELECT last_step FROM user_totp_steps WHERE user_id = $1', [id])).rows[0]?.last_step;

describe('useTotpCode', () => {
  it('accepts a code once: the same code again is refused, within its window and after', async () => {
    const id = await user();
    const secret = newTotpSecret();
    const code = await codeAt(secret, STEP);
    expect(await useTotpCode(db, id, secret, code, NOW)).toBe(true);
    expect(Number(await lastStep(id))).toBe(STEP);
    expect(await useTotpCode(db, id, secret, code, NOW)).toBe(false);
    expect(await useTotpCode(db, id, secret, code, NOW + 30_000)).toBe(false);
  });

  it('refuses a code of an earlier step once a later one was used, and takes the next step', async () => {
    const id = await user();
    const secret = newTotpSecret();
    expect(await useTotpCode(db, id, secret, await codeAt(secret, STEP), NOW)).toBe(true);
    // Still inside the window, but older than the code already used.
    expect(await useTotpCode(db, id, secret, await codeAt(secret, STEP - 1), NOW)).toBe(false);
    expect(await useTotpCode(db, id, secret, await codeAt(secret, STEP + 1), NOW)).toBe(true);
    expect(Number(await lastStep(id))).toBe(STEP + 1);
  });

  it('keeps one user from spending another one’s step', async () => {
    const [ann, bob] = [await user('ann'), await user('bob')];
    const secret = newTotpSecret();
    const code = await codeAt(secret, STEP);
    expect(await useTotpCode(db, ann, secret, code, NOW)).toBe(true);
    expect(await useTotpCode(db, bob, secret, code, NOW)).toBe(true);
  });

  it('records nothing for a wrong code', async () => {
    const id = await user();
    const secret = newTotpSecret();
    expect(await useTotpCode(db, id, secret, await codeAt(secret, STEP + 2), NOW)).toBe(false);
    expect(await lastStep(id)).toBeUndefined();
  });

  it('accepts the same code once when it arrives many times at once', async () => {
    const id = await user();
    const secret = newTotpSecret();
    const code = await codeAt(secret, STEP);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => useTotpCode(db, id, secret, code, NOW)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    // Also when the user already has a row (the conflict path of the upsert).
    const next = await codeAt(secret, STEP + 1);
    const again = await Promise.all(Array.from({ length: 12 }, () => useTotpCode(db, id, secret, next, NOW)));
    expect(again.filter(Boolean)).toHaveLength(1);
  });
});

describe('setTotpLastStep', () => {
  it('replaces the step whatever it was, for the code that turns a new secret on', async () => {
    const id = await user();
    await setTotpLastStep(db, id, STEP + 1);
    await setTotpLastStep(db, id, STEP - 1);
    expect(Number(await lastStep(id))).toBe(STEP - 1);
    const secret = newTotpSecret();
    expect(await useTotpCode(db, id, secret, await codeAt(secret, STEP - 1), NOW)).toBe(false);
    expect(await useTotpCode(db, id, secret, await codeAt(secret, STEP), NOW)).toBe(true);
  });
});
