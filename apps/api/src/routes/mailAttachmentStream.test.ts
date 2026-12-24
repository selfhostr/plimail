// Attachments streamed with ranges and ETags, and their thumbnails (specs/api/mail-read.md#mailgetattachment,
// #mailgetattachmentthumbnail), on real rows (PGlite) and the fake engine. Answers are checked against the
// contract (createTestApp validates responses).
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import pngjs from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { MailRuntime } from '../mail/context.ts';
import { readImageHeader, Thumbnails } from '../mail/thumbnails.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { mailRoutes } from './mail.ts';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie: string;
let userId: string;
let accountId: string;
let dir: string;
let thumbnails: Thumbnails;
let n = 0;

beforeEach(async () => {
  t = await createTestDb();
  deps = createTestDeps({}, t.db);
  dir = await mkdtemp(join(tmpdir(), 'plimail-thumbs-test-'));
  thumbnails = new Thumbnails({ dir });
  ({ app } = createTestApp(deps, { routes: [mailRoutes(new MailRuntime(), undefined, thumbnails)] }));
  userId = await addUser(t.db, 'ana');
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  accountId = await account(userId);
});
afterEach(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

async function account(owner: string) {
  const [row] = (
    await t.pool.query(
      'INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id',
      [owner, 'Work', `w${++n}@example.org`],
    )
  ).rows;
  await t.pool.query(
    "INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'INBOX', 'INBOX', '/')",
    [row.id],
  );
  deps.engine.addFolder(row.id, 'INBOX');
  return row.id as string;
}

type Part = { data: Uint8Array; type: string; filename: string; size?: number };

/** A message with attachments at parts 2, 3, ..., on the fake server and in the database. */
async function message(parts: Part[], acc = accountId) {
  const messageId = `m${++n}@example.org`;
  const uid = deps.engine.seed(acc, 'INBOX', {
    messageId,
    parts: Object.fromEntries(
      parts.map((p, i) => [String(i + 2), { content: p.data, contentType: p.type, filename: p.filename }]),
    ),
  });
  const attachments = parts.map((p, i) => ({
    part: String(i + 2),
    filename: p.filename,
    type: p.type,
    size: p.size ?? Math.ceil((p.data.byteLength * 4) / 3),
  }));
  const [row] = (
    await t.pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, subject, date, attachments)
       VALUES ($1, 'INBOX', $2, $3, 'files', now(), $4) RETURNING id`,
      [acc, uid, messageId, JSON.stringify(attachments)],
    )
  ).rows;
  return row.id as string;
}

const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers: { cookie, ...headers } });
const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());
const windows = () => deps.engine.calls.filter((c) => c.method === 'readPartWindow');

function png(width: number, height: number): Uint8Array {
  const img = new pngjs.PNG({ width, height });
  for (let i = 0; i < width * height; i++) img.data.set([i % 256, 100, 200, 255], i * 4);
  return new Uint8Array(pngjs.PNG.sync.write(img));
}

function jpg(width: number, height: number): Uint8Array {
  const data = Buffer.alloc(width * height * 4, 128);
  return new Uint8Array(jpeg.encode({ width, height, data }, 90).data);
}

describe('mail.getAttachment, streamed', () => {
  it.each(['binary', 'base64'] as const)(
    'serves the bytes, then ranges once the size is known, with ETag and 304 (%s server)',
    async (wire) => {
      deps.engine.partWire = wire;
      const data = new Uint8Array(randomBytes(3 * 1024 * 1024 + 17));
      const id = await message([{ data, type: 'application/pdf', filename: 'Rapport été.pdf' }]);
      const url = `/api/mail/messages/${id}/attachments/2`;

      const full = await get(url);
      expect(full.status).toBe(200);
      expect(full.headers.get('accept-ranges')).toBe('bytes');
      expect(full.headers.get('content-disposition')).toBe(
        `attachment; filename="Rapport _t_.pdf"; filename*=UTF-8''Rapport%20%C3%A9t%C3%A9.pdf`,
      );
      expect(full.headers.get('x-content-type-options')).toBe('nosniff');
      expect(full.headers.get('content-security-policy')).toBe(
        "sandbox; default-src 'none'; base-uri 'none'",
      );
      // the decoded size is not known before the first complete stream
      expect(full.headers.get('content-length')).toBeNull();
      expect(await bytes(full)).toEqual(data);
      const etag = full.headers.get('etag') as string;
      expect(etag).toMatch(/^"[0-9a-f]{40}"$/);

      const again = await get(url);
      expect(again.headers.get('content-length')).toBe(String(data.byteLength));
      expect(again.headers.get('etag')).toBe(etag);
      await again.body?.cancel();

      const part = await get(url, { range: 'bytes=1000-1999' });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-range')).toBe(`bytes 1000-1999/${data.byteLength}`);
      expect(part.headers.get('content-length')).toBe('1000');
      expect(await bytes(part)).toEqual(data.subarray(1000, 2000));

      const tail = await get(url, { range: 'bytes=-10' });
      expect(tail.status).toBe(206);
      expect(await bytes(tail)).toEqual(data.subarray(data.byteLength - 10));

      const open = await get(url, { range: `bytes=${data.byteLength - 5}-` });
      expect(await bytes(open)).toEqual(data.subarray(data.byteLength - 5));

      const past = await get(url, { range: `bytes=${data.byteLength}-` });
      expect(past.status).toBe(416);
      expect(past.headers.get('content-range')).toBe(`bytes */${data.byteLength}`);
      expect(await past.json()).toEqual({ error: 'Range not satisfiable' });

      // a stale If-Range: the whole file
      const stale = await get(url, { range: 'bytes=0-9', 'if-range': '"other"' });
      expect(stale.status).toBe(200);
      await stale.body?.cancel();

      const cached = await get(url, { 'if-none-match': etag });
      expect(cached.status).toBe(304);
      expect(await cached.text()).toBe('');
    },
  );

  it('sends the generic type to a client that names only that one, and its own type to anyone else', async () => {
    const data = new TextEncoder().encode('%PDF-1.4 x');
    const id = await message([{ data, type: 'application/pdf', filename: 'a.pdf' }]);
    const url = `/api/mail/messages/${id}/attachments/2`;
    const typeFor = async (accept?: string) => {
      const res = await get(url, accept === undefined ? {} : { accept });
      expect(res.status).toBe(200);
      expect(await bytes(res)).toEqual(data);
      expect(res.headers.get('content-disposition')).toContain('a.pdf');
      return res.headers.get('content-type');
    };
    // What the client generated from the contract sends: it refuses a type the contract does not name.
    expect(await typeFor('application/octet-stream, application/json')).toBe('application/octet-stream');
    expect(await typeFor('application/octet-stream;q=0.9, application/json')).toBe(
      'application/octet-stream',
    );
    for (const accept of [
      undefined,
      '*/*',
      'application/pdf',
      'application/octet-stream, application/pdf',
      'application/octet-stream, application/*',
      'application/octet-stream, */*;q=0.1',
    ]) {
      expect([accept, await typeFor(accept)]).toEqual([accept, 'application/pdf']);
    }
  });

  it('answers a first range by learning the size, without a second fetch for the next one', async () => {
    const data = new Uint8Array(randomBytes(200_000));
    const id = await message([{ data, type: 'application/octet-stream', filename: 'a.bin' }]);
    const url = `/api/mail/messages/${id}/attachments/2`;
    const first = await get(url, { range: 'bytes=10-19' });
    expect(first.status).toBe(206);
    expect(await bytes(first)).toEqual(data.subarray(10, 20));
    const before = windows().length;
    const second = await get(url, { range: 'bytes=100000-100009' });
    expect(await bytes(second)).toEqual(data.subarray(100_000, 100_010));
    // BINARY server: one window straight at the offset
    expect(windows().length - before).toBe(1);
  });

  it('streams a large part window by window: the client reading slowly pulls the server slowly', async () => {
    const data = new Uint8Array(randomBytes(24 * 1024 * 1024));
    const id = await message([
      { data, type: 'application/zip', filename: 'big.zip', size: 30 * 1024 * 1024 },
    ]);
    const res = await get(`/api/mail/messages/${id}/attachments/2`);
    expect(res.status).toBe(200);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(first.value?.byteLength).toBeLessThanOrEqual(1024 * 1024);
    // one window read for the headers, at most one more ahead: not the 24 MB
    expect(windows().length).toBeLessThanOrEqual(2);
    let total = first.value?.byteLength ?? 0;
    let largest = total;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      largest = Math.max(largest, value.byteLength);
    }
    expect(total).toBe(data.byteLength);
    expect(largest).toBeLessThanOrEqual(1024 * 1024);
    expect(windows().length).toBe(25);
  });

  it('previews inline from a stream, checks the magic bytes, and serves a range of a PDF', async () => {
    const pdf = new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(5000)]));
    const id = await message([
      { data: pdf, type: 'application/pdf', filename: 'r.pdf' },
      {
        data: new Uint8Array(Buffer.from('<script>alert(1)</script>')),
        type: 'image/png',
        filename: 'x.png',
      },
    ]);
    const res = await get(`/api/mail/messages/${id}/attachments/2?inline=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await bytes(res)).toEqual(pdf);
    const range = await get(`/api/mail/messages/${id}/attachments/2?inline=1`, { range: 'bytes=100-199' });
    expect(range.status).toBe(206);
    expect(await bytes(range)).toEqual(pdf.subarray(100, 200));
    const fake = await get(`/api/mail/messages/${id}/attachments/3?inline=1`);
    expect([fake.status, await fake.json()]).toEqual([415, { error: 'Not previewable' }]);
  });

  it("answers 404 for another user's attachment, before any IMAP read", async () => {
    const other = await addUser(t.db, 'bob');
    const id = await message(
      [{ data: png(4, 4), type: 'image/png', filename: 'p.png' }],
      await account(other),
    );
    for (const path of ['', '/thumbnail', '/thumbnail?size=128']) {
      const res = await get(`/api/mail/messages/${id}/attachments/2${path}`, { range: 'bytes=0-1' });
      expect([path, res.status, await res.json()]).toEqual([path, 404, { error: 'Message not found' }]);
    }
    expect(windows()).toHaveLength(0);
  });
});

describe('mail.getAttachmentThumbnail', () => {
  it('makes JPEG thumbnails of PNG and JPEG at each size, keeps the aspect, never enlarges, caches them', async () => {
    const id = await message([
      { data: png(1000, 500), type: 'image/png', filename: 'wide.png' },
      { data: jpg(300, 600), type: 'image/jpeg', filename: 'tall.jpg' },
    ]);
    const cases: Array<[string, string, number, number]> = [
      ['2', '128', 128, 64],
      ['2', '256', 256, 128],
      ['2', '512', 512, 256],
      ['3', '128', 64, 128],
      ['3', '512', 256, 512],
    ];
    for (const [part, size, w, h] of cases) {
      const res = await get(`/api/mail/messages/${id}/attachments/${part}/thumbnail?size=${size}`);
      expect([part, size, res.status]).toEqual([part, size, 200]);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('private, max-age=604800');
      const out = await bytes(res);
      expect(res.headers.get('content-length')).toBe(String(out.byteLength));
      expect(readImageHeader(out, 'jpeg')).toMatchObject({ width: w, height: h });
    }
    // a small image stays its size; the default is 256
    const small = await message([{ data: png(40, 30), type: 'image/png', filename: 's.png' }]);
    const s = await get(`/api/mail/messages/${small}/attachments/2/thumbnail`);
    expect(readImageHeader(await bytes(s), 'jpeg')).toMatchObject({ width: 40, height: 30 });

    // the second time from the disk cache, without reading the server; 304 on the ETag
    const before = windows().length;
    const again = await get(`/api/mail/messages/${id}/attachments/2/thumbnail?size=128`);
    expect(again.status).toBe(200);
    expect(windows().length).toBe(before);
    expect(thumbnails.cacheBytes()).toBeGreaterThan(0);
    const etag = again.headers.get('etag') as string;
    expect(
      (await get(`/api/mail/messages/${id}/attachments/2/thumbnail?size=128`, { 'if-none-match': etag }))
        .status,
    ).toBe(304);
  });

  it('turns a JPEG the way its EXIF orientation says', async () => {
    const plain = jpg(200, 100);
    // APP1 Exif, big-endian TIFF, IFD0 with Orientation = 6 (rotate 90 degrees clockwise)
    const tiff = Buffer.from([
      0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
    ]);
    const body = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
    const app1 = Buffer.concat([
      Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]),
      body,
    ]);
    const rotated = new Uint8Array(
      Buffer.concat([Buffer.from(plain.subarray(0, 2)), app1, Buffer.from(plain.subarray(2))]),
    );
    expect(readImageHeader(rotated, 'jpeg')).toEqual({ width: 200, height: 100, orientation: 6 });
    const id = await message([{ data: rotated, type: 'image/jpeg', filename: 'r.jpg' }]);
    const res = await get(`/api/mail/messages/${id}/attachments/2/thumbnail?size=128`);
    expect(readImageHeader(await bytes(res), 'jpeg')).toMatchObject({ width: 64, height: 128 });
  });

  it('refuses decompression bombs from the header, other types, fake images and bad sizes', async () => {
    // a PNG whose header claims 30000 x 30000 pixels: refused before decoding
    const bomb = png(8, 8);
    Buffer.from(bomb.buffer).writeUInt32BE(30_000, 16);
    Buffer.from(bomb.buffer).writeUInt32BE(30_000, 20);
    // a JPEG whose frame header claims 20000 x 20000
    const jbomb = jpg(8, 8);
    const sof = jbomb.findIndex((b, i) => b === 0xff && jbomb[i + 1] === 0xc0);
    Buffer.from(jbomb.buffer).writeUInt16BE(20_000, sof + 5);
    Buffer.from(jbomb.buffer).writeUInt16BE(20_000, sof + 7);
    const id = await message([
      { data: bomb, type: 'image/png', filename: 'bomb.png' },
      { data: jbomb, type: 'image/jpeg', filename: 'bomb.jpg' },
      { data: new Uint8Array(Buffer.from('GIF89a')), type: 'image/gif', filename: 'a.gif' },
      { data: new Uint8Array(Buffer.from('%PDF-1.7')), type: 'image/png', filename: 'lie.png' },
      { data: png(4, 4), type: 'image/png', filename: 'huge.png', size: 40 * 1024 * 1024 },
    ]);
    const call = async (part: string, q = '') => {
      const res = await get(`/api/mail/messages/${id}/attachments/${part}/thumbnail${q}`);
      return [res.status, await res.json()];
    };
    expect(await call('2')).toEqual([413, { error: 'Image too large for a thumbnail' }]);
    expect(await call('3')).toEqual([413, { error: 'Image too large for a thumbnail' }]);
    const fetched = windows().length;
    expect(await call('4')).toEqual([415, { error: 'Not thumbnailable' }]);
    expect(await call('6')).toEqual([413, { error: 'Image too large for a thumbnail' }]);
    // decided on the declared type and size: nothing read from the server
    expect(windows().length).toBe(fetched);
    expect(await call('5')).toEqual([415, { error: 'Not thumbnailable' }]);
    expect(await call('2', '?size=100')).toEqual([400, { error: 'Invalid thumbnail size' }]);
    expect(await call('9')).toEqual([404, { error: 'Attachment not found' }]);
  });

  it('gives up on an image that takes too long, and answers 503 when the queue is full', async () => {
    const slow = new Thumbnails({ dir, timeoutMs: 1 });
    await expect(slow.make('k', png(2000, 2000), 'png', 128)).rejects.toMatchObject({ reason: 'too_large' });
    const busy = new Thumbnails({ dir, concurrency: 1, maxQueue: 0 });
    const first = busy.make('a', png(500, 500), 'png', 128);
    await expect(busy.make('b', png(500, 500), 'png', 128)).rejects.toMatchObject({ reason: 'busy' });
    await first;
  });

  it('caps the requests of one user: past the slots they wait in order, past the waiting cap 503', async () => {
    const shared = new Thumbnails({ dir, maxPerOwner: 2, maxOwnerWaiting: 1 });
    const first = await shared.ownerSlot('u1');
    const second = await shared.ownerSlot('u1');
    let third: (() => void) | null = null;
    const waiting = shared.ownerSlot('u1').then((release) => {
      third = release;
    });
    await expect(shared.ownerSlot('u1')).rejects.toMatchObject({ reason: 'busy' });
    // another user is not affected
    (await shared.ownerSlot('u2'))();
    await new Promise((r) => setTimeout(r, 5));
    expect(third).toBeNull();
    // a freed slot goes to the one waiting; releasing twice frees it once
    first();
    first();
    await waiting;
    expect(third).not.toBeNull();
    second();
    (third as unknown as () => void)();
    // both slots are free again
    const again = [await shared.ownerSlot('u1'), await shared.ownerSlot('u1')];
    for (const release of again) release();
  });

  it('serves every thumbnail of a message asked at once, past the per-user slots', async () => {
    const shared = new Thumbnails({ dir, maxPerOwner: 1 });
    const out = await Promise.all(
      ['a', 'b', 'c'].map(async (k) => {
        const release = await shared.ownerSlot('u1');
        try {
          return await shared.make(k, png(300, 300), 'png', 128);
        } finally {
          release();
        }
      }),
    );
    expect(out.every((b) => b.byteLength > 0)).toBe(true);
  });

  it('keeps thumbnails in memory when the cache directory cannot be used', async () => {
    const blocked = join(dir, 'file');
    await writeFile(blocked, 'not a directory');
    const mem = new Thumbnails({ dir: join(blocked, 'sub') });
    const out = await mem.make('k', png(50, 50), 'png', 128);
    expect(await mem.cached('k')).toEqual(out);
    expect(mem.cacheBytes()).toBe(out.byteLength);
  });

  it('evicts the least recently used thumbnails past the cache cap', async () => {
    const one = (await new Thumbnails({ dir: join(dir, 'probe') }).make('x', png(300, 300), 'png', 128))
      .byteLength;
    const cap = Math.floor(one * 2.5);
    const small = new Thumbnails({ dir, maxBytes: cap });
    for (const k of ['a', 'b', 'c', 'd']) await small.make(k, png(300, 300), 'png', 128);
    expect(small.cacheBytes()).toBeLessThanOrEqual(cap);
    expect(await small.cached('c')).not.toBeNull();
    expect(await small.cached('d')).not.toBeNull();
    expect(await small.cached('a')).toBeNull();
  });
});

describe('mail.getAttachmentsZip', () => {
  it('sends every attachment in one archive of a known size, and gives the slot back', async () => {
    const pdf = new Uint8Array(randomBytes(600_000));
    const note = new TextEncoder().encode('a note');
    const id = await message([
      { data: pdf, type: 'application/pdf', filename: 'a.pdf' },
      { data: note, type: 'text/plain', filename: 'a.pdf' },
    ]);
    const url = `/api/mail/messages/${id}/attachments.zip`;
    const res = await get(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('files-attachments.zip');
    expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'; base-uri 'none'");
    const zip = Buffer.from(await bytes(res));
    expect(res.headers.get('content-length')).toBe(String(zip.length));
    for (const part of [pdf, note, 'a.pdf', 'a (2).pdf'])
      expect(zip.includes(Buffer.from(part as string))).toBe(true);
    // A download given up half way leaves nothing behind.
    await (await get(url)).body?.cancel();
    const last = await get(url);
    expect(last.status).toBe(200);
    await last.body?.cancel();
  });
});
