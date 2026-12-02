import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { deleteUnreferencedSignatureImages, startSignatureImageCleanup } from './signatureImageCleanup.ts';

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const ACC = '00000000-0000-4000-8000-0000000000a1';
const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
const PNG = Buffer.from('x');

let t: TestDb;

async function image(n: number, user: string, age: string) {
  await t.pool.query(
    `INSERT INTO signature_images (id, user_id, content_type, data, width, height, created_at)
     VALUES ($1,$2,'image/png',$3,1,1, now() - $4::interval)`,
    [id(n), user, PNG, age],
  );
}
const left = async () =>
  (await t.pool.query('SELECT id FROM signature_images ORDER BY id')).rows.map((r) => r.id);

beforeAll(async () => {
  t = await createTestDb();
  await t.pool.query("INSERT INTO users (id, username) VALUES ($1,'u1'), ($2,'u2')", [U1, U2]);
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address, signature) VALUES ($1,$2,'A','a@x.org',$3)",
    [ACC, U1, `<img src="/api/signature-images/${id(2).toUpperCase()}">`],
  );
  await t.pool.query(
    `INSERT INTO account_aliases (account_id, email, name, signature) VALUES ($1,'al@x.org','Al',$2)`,
    [ACC, `<img src="/api/signature-images/${id(3)}">`],
  );
  await t.pool.query(`INSERT INTO signatures (user_id, name, html) VALUES ($1,'lib',$2)`, [
    U1,
    `<img src="/api/signature-images/${id(4)}">`,
  ]);
}, 60_000);
afterAll(() => t.close());

describe('deleteUnreferencedSignatureImages', () => {
  it('deletes old unreferenced images and keeps referenced and recent ones', async () => {
    await image(1, U1, '8 days'); // orphan
    await image(2, U1, '8 days'); // account signature (upper case id in the HTML)
    await image(3, U1, '8 days'); // alias signature
    await image(4, U1, '8 days'); // library signature
    await image(5, U1, '1 day'); // inside the grace period
    await image(6, U2, '30 days'); // orphan of another user
    expect(await deleteUnreferencedSignatureImages(t.db)).toBe(2);
    expect(await left()).toEqual([id(2), id(3), id(4), id(5)]);
  });

  it('keeps every image of a user with a scheduled send not yet settled', async () => {
    await image(6, U2, '30 days');
    await t.pool.query(
      `INSERT INTO scheduled_messages (user_id, account_id, client_key, send_at, due_at, status)
       VALUES ($1,$2,'20000000-0000-4000-8000-000000000001', now() + interval '1 day', now() + interval '1 day', 'scheduled')`,
      [U2, ACC],
    );
    expect(await deleteUnreferencedSignatureImages(t.db)).toBe(0);
    await t.pool.query("UPDATE scheduled_messages SET status = 'sent' WHERE user_id = $1", [U2]);
    expect(await deleteUnreferencedSignatureImages(t.db)).toBe(1);
  });
});

describe('deleteUnreferencedSignatureImages lock retries', () => {
  // The locks themselves need two sessions, so a real server: test/signature-image-cleanup.pg.test.ts.
  const busy = Object.assign(new Error('could not obtain lock on relation "signatures"'), { code: '55P03' });
  const flaky = (failures: number, err: Error = busy) => {
    let calls = 0;
    const db = {
      transaction: () => ({
        execute: async () => {
          calls++;
          if (calls <= failures) throw err;
          return 3;
        },
      }),
    };
    return { db: db as never, calls: () => calls };
  };

  it('tries again while a writer holds a table, then runs', async () => {
    const f = flaky(2);
    expect(await deleteUnreferencedSignatureImages(f.db, { retryMs: 1 })).toBe(3);
    expect(f.calls()).toBe(3);
  });

  it('gives up after its attempts, and never retries another error', async () => {
    const f = flaky(10);
    await expect(deleteUnreferencedSignatureImages(f.db, { attempts: 4, retryMs: 1 })).rejects.toBe(busy);
    expect(f.calls()).toBe(4);
    const other = new Error('boom');
    const g = flaky(10, other);
    await expect(deleteUnreferencedSignatureImages(g.db, { retryMs: 1 })).rejects.toBe(other);
    expect(g.calls()).toBe(1);
  });
});

describe('startSignatureImageCleanup', () => {
  it('runs at once and again on its interval until stopped', async () => {
    let tick: () => void = () => {};
    let cleared = false;
    const clock = {
      setInterval: (fn: () => void) => {
        tick = fn;
        return { unref() {} };
      },
      clearInterval: () => {
        cleared = true;
      },
    };
    await image(7, U2, '30 days');
    const job = startSignatureImageCleanup(t.db, { info() {}, error() {} } as never, 20, clock);
    await job.settled();
    expect(await left()).not.toContain(id(7));
    await image(8, U2, '30 days');
    tick();
    await job.settled();
    expect(await left()).not.toContain(id(8));
    job.stop();
    expect(cleared).toBe(true);
    await image(9, U2, '30 days');
    expect(await left()).toContain(id(9));
  });
});
