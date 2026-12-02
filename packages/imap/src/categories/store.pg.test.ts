import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CategorySettingsCache, loadCategorySettings, recategorize, setCategory } from './store.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

describe.skipIf(!url)('categories store (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';
  let otherAccountId = '';
  let uid = 0;

  async function message(
    o: { from?: string; bulk?: boolean | null; category?: string | null; deleted?: boolean } = {},
  ) {
    const r = await pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, from_email, is_bulk, category, is_deleted)
       VALUES ($1, 'INBOX', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        accountId,
        ++uid,
        `<c${uid}@t>`,
        o.from ?? 'ann@people.example',
        o.bulk ?? false,
        o.category ?? null,
        o.deleted ?? false,
      ],
    );
    return r.rows[0].id as string;
  }
  const categoryOf = async (id: string) =>
    (await pool.query('SELECT category FROM messages WHERE id = $1', [id])).rows[0]?.category;
  const setFlag = (on: boolean) =>
    pool.query('UPDATE email_accounts SET categorization_enabled = $2 WHERE id = $1', [accountId, on]);
  const setPreference = (on: boolean | null) =>
    pool.query(
      `UPDATE users SET preferences = CASE WHEN $2::boolean IS NULL THEN '{}'::jsonb
         ELSE jsonb_build_object('categorizationEnabled', $2::boolean) END WHERE id = $1`,
      [userId, on],
    );

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('cat-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'c', 'me@t.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    const o = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('cat-other-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const oa = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'o', 'o@t.test') RETURNING id`,
      [o.rows[0].id],
    );
    otherAccountId = oa.rows[0].id;
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = ANY($1)', [[accountId, otherAccountId]]);
    await pool.query('DELETE FROM category_list_sources WHERE user_id = $1', [userId]);
    await setFlag(false);
    await setPreference(null);
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('is on by the account flag or the user preference, with the enabled sources only', async () => {
    expect((await loadCategorySettings(db, accountId))?.enabled).toBe(false);
    await setPreference(true);
    expect((await loadCategorySettings(db, accountId))?.enabled).toBe(true);
    await setPreference(false);
    await setFlag(true);
    await pool.query(
      `INSERT INTO category_list_sources (user_id, source_type, value, enabled)
       VALUES ($1, 'manual', 'friends.example', true), ($1, 'manual', 'off.example', false),
              ($1, 'builtin', 'social_networks', true)`,
      [userId],
    );
    const s = await loadCategorySettings(db, accountId);
    expect(s?.userId).toBe(userId);
    expect(s?.socialDomains.has('friends.example')).toBe(true);
    expect(s?.socialDomains.has('linkedin.com')).toBe(true);
    expect(s?.socialDomains.has('off.example')).toBe(false);
    expect(await loadCategorySettings(db, '00000000-0000-0000-0000-000000000000')).toBeNull();
  });

  it('caches the classifier per account until the user invalidates it', async () => {
    const cache = new CategorySettingsCache(db);
    expect(await cache.classifier(accountId)).toBeNull();
    await setFlag(true);
    expect(await cache.classifier(accountId)).toBeNull();
    cache.invalidate('someone-else');
    expect(await cache.classifier(accountId)).toBeNull();
    cache.invalidate(userId);
    const classify = await cache.classifier(accountId);
    expect(classify?.({ fromEmail: 'a@ups.com' })).toBe('automated');
    expect(classify?.({ fromEmail: 'a@b.example', headerCategory: 'promotion' })).toBe('promotion');
  });

  it('reads the settings again once they are old', async () => {
    let now = 0;
    const cache = new CategorySettingsCache(db, { ttlMs: 1000, now: () => now });
    expect(await cache.classifier(accountId)).toBeNull();
    await setFlag(true);
    now = 1001;
    expect(await cache.classifier(accountId)).not.toBeNull();
  });

  it('sets one category on many messages of the user, primary as chosen, never another user’s', async () => {
    const a = await message();
    const b = await message({ category: 'newsletter' });
    const foreign = await pool.query(
      `INSERT INTO messages (account_id, folder, uid, category) VALUES ($1, 'INBOX', 1, 'social') RETURNING id`,
      [otherAccountId],
    );
    const foreignId = foreign.rows[0].id as string;
    const changed = await setCategory(db, userId, [a, b, foreignId], 'primary');
    expect(changed.sort()).toEqual([a, b].sort());
    expect(await categoryOf(a)).toBe('primary');
    expect(await categoryOf(b)).toBe('primary');
    expect(await categoryOf(foreignId)).toBe('social');
    expect(await setCategory(db, userId, [], 'social')).toEqual([]);
    await expect(setCategory(db, userId, [a], 'spam' as never)).rejects.toThrow(RangeError);
  });

  it('recategorizes only uncategorized live rows, every one of them across batches', async () => {
    await setFlag(true);
    await pool.query(
      `INSERT INTO category_list_sources (user_id, source_type, value) VALUES ($1, 'manual', 'friends.example')`,
      [userId],
    );
    const social = await message({ from: 'x@friends.example', bulk: true });
    const bulk = await message({ bulk: true });
    const plain = await message();
    const chosen = await message({ bulk: true, category: 'primary' });
    const deleted = await message({ bulk: true, deleted: true });
    const many = [];
    for (let i = 0; i < 7; i++) many.push(await message({ bulk: i % 2 === 0 }));

    expect(await recategorize(db, accountId, 3)).toBe(10);
    expect(await categoryOf(social)).toBe('social');
    expect(await categoryOf(bulk)).toBe('newsletter');
    expect(await categoryOf(plain)).toBeNull();
    expect(await categoryOf(chosen)).toBe('primary');
    expect(await categoryOf(deleted)).toBeNull();
    for (const [i, id] of many.entries())
      expect(await categoryOf(id)).toBe(i % 2 === 0 ? 'newsletter' : null);
  });

  it('does not recategorize while categorization is off', async () => {
    const bulk = await message({ bulk: true });
    expect(await recategorize(db, accountId)).toBeNull();
    expect(await categoryOf(bulk)).toBeNull();
  });
});
