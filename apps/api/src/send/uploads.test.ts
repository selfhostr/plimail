import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { MAX_LIVE_BYTES, startUploadPurge, storeUpload, UPLOAD_PURGE_MS } from './uploads.ts';

const U1 = '00000000-0000-4000-8000-000000000001';
const log = { info() {}, error() {} } as never;

let t: TestDb;

async function upload(name: string, expiresIn: string, size = 1) {
  await t.pool.query(
    `INSERT INTO mail_attachment_uploads (user_id, filename, content_type, size, data, expires_at)
     VALUES ($1, $2, 'application/octet-stream', $3, '\\x00', now() + $4::interval)`,
    [U1, name, size, expiresIn],
  );
}
const left = async () =>
  (await t.pool.query('SELECT filename FROM mail_attachment_uploads ORDER BY filename')).rows.map(
    (r) => r.filename,
  );

beforeAll(async () => {
  t = await createTestDb();
  await t.pool.query("INSERT INTO users (id, username) VALUES ($1,'u1')", [U1]);
}, 60_000);
afterAll(() => t.close());
afterEach(async () => {
  vi.useRealTimers();
  await t.pool.query('DELETE FROM mail_attachment_uploads');
});

describe('startUploadPurge', () => {
  it('purges expired uploads at boot and on its interval, with an unref timer, until stopped', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await upload('a-expired', '-1 hour');
    await upload('b-live', '1 hour');
    const job = startUploadPurge(t.db, log);
    await job.settled();
    expect(await left()).toEqual(['b-live']);
    expect(vi.getTimerCount()).toBe(1);

    await upload('c-expired', '-1 minute');
    vi.advanceTimersByTime(UPLOAD_PURGE_MS - 1);
    await job.settled();
    expect(await left()).toEqual(['b-live', 'c-expired']);
    vi.advanceTimersByTime(1);
    await job.settled();
    expect(await left()).toEqual(['b-live']);

    job.stop();
    expect(vi.getTimerCount()).toBe(0);
    await upload('d-expired', '-1 minute');
    vi.advanceTimersByTime(UPLOAD_PURGE_MS * 2);
    await job.settled();
    expect(await left()).toEqual(['b-live', 'd-expired']);
  });

  it('unrefs its timer, so it never keeps the process alive', () => {
    const unref = vi.fn();
    const job = startUploadPurge(t.db, log, 10, {
      setInterval: () => ({ unref }),
      clearInterval: () => {},
      now: () => new Date(),
    });
    expect(unref).toHaveBeenCalledOnce();
    job.stop();
    return job.settled();
  });

  it('logs a failed run and keeps going', async () => {
    let tick = () => {};
    const error = vi.fn();
    const broken = {
      withTables: () => ({
        deleteFrom: () => {
          throw new Error('db down');
        },
      }),
    };
    const job = startUploadPurge(broken as never, { info() {}, error } as never, 10, {
      setInterval: (fn) => {
        tick = fn;
        return { unref() {} };
      },
      clearInterval: () => {},
      now: () => new Date(),
    });
    await job.settled();
    tick();
    await job.settled();
    expect(error).toHaveBeenCalledTimes(2);
    job.stop();
  });
});

describe('storeUpload', () => {
  it('an expired upload never fills the quota', async () => {
    await upload('old', '-1 hour', MAX_LIVE_BYTES);
    const now = new Date();
    const file = { filename: 'n.bin', contentType: 'application/octet-stream', data: Buffer.alloc(10) };
    expect(await storeUpload(t.db, U1, file, now)).not.toBe('full');
    await upload('big', '1 hour', MAX_LIVE_BYTES - 10);
    expect(await storeUpload(t.db, U1, file, now)).toBe('full');
  });
});
