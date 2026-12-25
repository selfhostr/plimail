// chat.getAttachmentThumbnail (specs/api/chat.md): the photo of a message at the size the thread shows it, for those
// who may read the file and nobody else, with its colours and turned the right way.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CHAT_LIMITS } from '../chat/limits.ts';
import { readImageHeader, Thumbnails } from '../mail/thumbnails.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { jpegColours } from './chatThumbnail.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t?.close());

/** A photo of `w` x `h`, with a colour profile and lying on its side (EXIF orientation 6). */
function photo(w: number, h: number): Buffer {
  const raw = jpeg.encode({ width: w, height: h, data: randomBytes(w * h * 4) }, 60).data;
  const segment = (marker: number, body: Buffer) => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  const exif = Buffer.concat([
    Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01', 'latin1'),
    Buffer.from([0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]),
  ]);
  const icc = Buffer.from('ICC_PROFILE\0\x01\x01the colours of a phone', 'latin1');
  return Buffer.concat([raw.subarray(0, 2), segment(0xe1, exif), segment(0xe2, icc), raw.subarray(2)]);
}

/** The same header with one component: enough for what is read of it. */
function inGrey(source: Buffer): Buffer {
  const out = Buffer.from(source);
  const sof = out.indexOf(Buffer.from([0xff, 0xc0]));
  out[sof + 9] = 1;
  return out;
}

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const person = async (admin = false) => {
    const { rows } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id",
      [randomUUID()],
    );
    const id = rows[0].id as string;
    deps.users.add(id, admin);
    const cookie = await loginCookie(deps, { userId: id });
    const call = (
      method: string,
      path: string,
      body?: object | Uint8Array,
      headers: Record<string, string> = {},
    ) =>
      app.request(path, {
        method,
        headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json', ...headers },
        ...(body ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
      });
    return { id, call };
  };
  const root = await person(true);
  const { org } = await jsonOf(await root.call('POST', '/api/admin/chat/orgs', { name: randomUUID() }));
  const member = async (role = 'member') => {
    const p = await person();
    await root.call('PUT', `/api/admin/chat/orgs/${org.id}/members/${p.id}`, { role });
    return p;
  };
  return { person, member, deps };
}

it('serves the photo small to the members of the conversation, and to nobody else', async () => {
  const w = await world();
  const [ann, ben, out] = [await w.member('admin'), await w.member(), await w.member()];
  const { team } = await jsonOf(
    await ann.call('POST', '/api/chat/teams', { name: 'photos', memberIds: [ben.id] }),
  );
  const add = async (data: Buffer, name: string, type: string) => {
    const path = `/api/chat/conversations/${team.id}/attachments`;
    const headers = { 'content-type': type, 'x-filename': name };
    return (await jsonOf(await ann.call('POST', path, data, headers))).attachment;
  };
  const source = photo(1200, 800);
  const file = await add(source, 'a.jpg', 'image/jpeg');
  const url = `${file.url}/thumbnail`;
  // Not sent yet: its author only.
  expect((await ben.call('GET', url)).status).toBe(404);
  const sent = await ann.call('POST', `/api/chat/conversations/${team.id}/messages`, {
    text: 'x',
    attachmentIds: [file.id],
  });
  expect(sent.status).toBeLessThan(300);
  for (const other of [out, await w.person()]) expect((await other.call('GET', url)).status).toBe(404);
  // On a busy machine the first answer may be the file itself, the picture is then ready soon after.
  let res = await ben.call('GET', url);
  for (let i = 0; i < 50 && res.status === 302; i++) {
    expect(res.headers.get('location')).toBe(file.url);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await new Promise((done) => setTimeout(done, 200));
    res = await ben.call('GET', url);
  }
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/jpeg');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  const small = new Uint8Array(await res.arrayBuffer());
  expect(readImageHeader(small, 'jpeg')).toMatchObject({ width: 427, height: 640, orientation: 1 });
  expect(jpegColours(small)).toHaveLength(1);
  expect(small.length).toBeLessThan(source.length / 2);

  // A small one, and one that is not a photo, are as well as they are.
  const tiny = await add(photo(64, 64), 'b.jpg', 'image/jpeg');
  expect((await ann.call('GET', `${tiny.url}/thumbnail`)).headers.get('location')).toBe(tiny.url);

  // One in grey, large as it is, is looked at once.
  const grey = await add(inGrey(source), 'c.jpg', 'image/jpeg');
  const reads = vi.spyOn(Thumbnails.prototype, 'ownerSlot');
  for (let i = 0; i < 3; i++) {
    expect((await ann.call('GET', `${grey.url}/thumbnail`)).headers.get('location')).toBe(grey.url);
    await new Promise((done) => setTimeout(done, 400));
  }
  expect(reads).toHaveBeenCalledTimes(1);
  reads.mockRestore();

  // Counted with the downloads, as the file.
  const { max, windowMs } = CHAT_LIMITS.downloads;
  for (let i = 0; i < max; i++) w.deps.auth.limiter.consume(`chat-downloads:${ben.id}`, max, windowMs);
  expect((await ben.call('GET', url)).status).toBe(429);
}, 60_000);

it('keeps the colour profile only of a photo in three colours', () => {
  expect(jpegColours(photo(32, 16))?.map((s) => Buffer.from(s).toString('latin1'))).toEqual([
    expect.stringContaining('the colours of a phone'),
  ]);
  expect(jpegColours(Buffer.from('not a picture'))).toBeNull();
});

it('makes a small JPEG, turned and with the colours of the photo', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'thumbs-'));
  const thumbs = new Thumbnails({ dir });
  const source = photo(1200, 800);
  const colours = jpegColours(source) ?? [];
  const out = await thumbs.make('k', source, 'jpeg', 640, (b) =>
    Buffer.concat([b.subarray(0, 2), ...colours, b.subarray(2)]),
  );
  expect(readImageHeader(out, 'jpeg')).toMatchObject({ width: 427, height: 640, orientation: 1 });
  expect(jpegColours(out)).toHaveLength(1);
  expect(await thumbs.cached('k')).toEqual(new Uint8Array(out));
  await rm(dir, { recursive: true, force: true });
});
