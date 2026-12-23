// chat.profiles, chat.updateProfile, chat.uploadPhoto, chat.deletePhoto, chat.photo (specs/api/chat-profile.md): the
// photo is resized to a square JPEG without its metadata, served to the members of its owner's organisation only,
// refused past its limits; the custom status and job title are cleaned and bounded, an expired status is not
// returned; every change (photo, status, title or display name) is told to the organisation.
import type { WsServerEvent } from '@plimail/contract';
import jpeg from 'jpeg-js';
import pngjs from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { PHOTO_RATE_LIMIT } from './chatProfile.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function user(name = 'u'): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}${++n}`,
  ]);
  return r?.id as string;
}

/** A PNG of `w` x `h`: red on the left half, blue on the right. */
function png(w: number, h: number): Uint8Array {
  const img = new pngjs.PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      img.data[i] = x < w / 2 ? 255 : 0;
      img.data[i + 2] = x < w / 2 ? 0 : 255;
      img.data[i + 3] = 255;
    }
  return new Uint8Array(pngjs.PNG.sync.write(img));
}

/** A JPEG of `w` x `h` carrying an EXIF block with a GPS-like marker string. */
function jpegWithExif(w: number, h: number): Uint8Array {
  const data = new Uint8Array(w * h * 4).fill(200);
  const plain = new Uint8Array(jpeg.encode({ width: w, height: h, data }, 90).data);
  const tiff = Buffer.concat([
    Buffer.from('MM\0*\0\0\0\x08', 'latin1'),
    Buffer.from([0, 0]),
    Buffer.from('GPS-SECRET-PLACE', 'latin1'),
  ]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]),
    body,
  ]);
  return new Uint8Array(Buffer.concat([plain.subarray(0, 2), app1, plain.subarray(2)]));
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const cookieOf = async (who: string) => {
    let cookie = cookies.get(who);
    if (!cookie) {
      deps.users.add(who, who === root);
      cookie = await loginCookie(deps, { userId: who });
      cookies.set(who, cookie);
    }
    return cookie;
  };
  const call = async (who: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        cookie: await cookieOf(who),
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const upload = async (
    who: string,
    bytes: Uint8Array,
    type = 'image/png',
    headers: Record<string, string> = {},
  ) =>
    app.request('/api/chat/profile/photo', {
      method: 'PUT',
      headers: {
        cookie: await cookieOf(who),
        'X-Requested-With': 'Plimail',
        'content-type': type,
        ...headers,
      },
      body: bytes,
    });
  const get = async (who: string, path: string, headers: Record<string, string> = {}) =>
    app.request(path, { headers: { cookie: await cookieOf(who), ...headers } });
  const orgs = new Map<string, string>();
  const org = async (name: string, people: number) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    orgs.set(name, o.id);
    const ids: string[] = [];
    for (let i = 0; i < people; i++) {
      const id = await user(`${name}-m`);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role: 'member' });
      ids.push(id);
    }
    return ids;
  };
  const profileEvents = () =>
    sent.filter(([, e]) => e.type === 'chat' && e.kind === 'profile') as Array<
      [string, Extract<WsServerEvent, { type: 'chat' }>]
    >;
  return { deps, root, call, ok, upload, get, org, orgs, sent, profileEvents };
}

describe('chat profile: visibility', () => {
  it('a user in no organisation gets 404 everywhere, and cannot read a member photo', async () => {
    const w = await world();
    const [a] = (await w.org('ProfA', 1)) as [string];
    await w.upload(a, png(40, 40));
    const lone = await user('lone');
    for (const res of [
      await w.call(lone, 'GET', '/api/chat/profiles'),
      await w.upload(lone, png(8, 8)),
      await w.call(lone, 'DELETE', '/api/chat/profile/photo'),
      await w.get(lone, `/api/chat/photos/${a}`),
    ]) {
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Not found', code: 'chat_not_found' });
    }
    expect(
      (await q('SELECT count(*)::int AS n FROM chat_profile_photos WHERE user_id = $1', [lone]))[0]?.n,
    ).toBe(0);
  });

  it('serves a photo to the members of its organisation only, and tells them only', async () => {
    const w = await world();
    const [a1, a2] = (await w.org('ProfB', 2)) as [string, string];
    const [b1] = (await w.org('ProfC', 1)) as [string];
    const res = await w.upload(a1, png(600, 300));
    expect(res.status).toBe(200);
    const { profile } = await jsonOf(res);
    expect(profile.userId).toBe(a1);
    expect(profile.photoUrl).toMatch(new RegExp(`^/api/chat/photos/${a1}\\?v=[A-Za-z0-9_-]+$`));
    expect(
      w
        .profileEvents()
        .map(([to]) => to)
        .sort(),
    ).toEqual([a1, a2].sort());
    expect(w.profileEvents()[0]?.[1]).toEqual({ type: 'chat', kind: 'profile', userId: a1 });

    const { profiles } = await w.ok(a2, 'GET', '/api/chat/profiles');
    expect(profiles).toHaveLength(2);
    const none = { customStatus: null, jobTitle: null, decoration: null };
    expect(profiles).toContainEqual({ userId: a1, photoUrl: profile.photoUrl, ...none });
    expect(profiles).toContainEqual({ userId: a2, photoUrl: null, ...none });
    expect((await w.ok(b1, 'GET', '/api/chat/profiles')).profiles).toEqual([
      { userId: b1, photoUrl: null, ...none },
    ]);

    const served = await w.get(a2, profile.photoUrl);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/jpeg');
    expect(served.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    const etag = served.headers.get('etag') as string;
    expect(etag).toMatch(/^".+"$/);
    // A square JPEG of 256 x 256, the centre of the upload: red on the left half, blue on the right.
    const out = jpeg.decode(new Uint8Array(await served.arrayBuffer()), { useTArray: true });
    expect([out.width, out.height]).toEqual([256, 256]);
    const at = (x: number) => [out.data[(128 * 256 + x) * 4], out.data[(128 * 256 + x) * 4 + 2]] as number[];
    expect(at(20)[0]).toBeGreaterThan(200);
    expect(at(235)[1]).toBeGreaterThan(200);
    expect((await w.get(a2, `/api/chat/photos/${a1}`, { 'if-none-match': etag })).status).toBe(304);

    // Another organisation: the same 404 as no photo at all.
    const foreign = await w.get(b1, `/api/chat/photos/${a1}`);
    expect(foreign.status).toBe(404);
    expect(await jsonOf(foreign)).toEqual({ error: 'Not found', code: 'chat_not_found' });
    expect((await w.get(a1, `/api/chat/photos/${a2}`)).status).toBe(404);
    expect((await w.get(a1, `/api/chat/photos/${b1}`)).status).toBe(404);
    expect((await w.get(a1, '/api/chat/photos/not-an-id')).status).toBe(400);
    // b1 heard nothing.
    expect(w.profileEvents().map(([to]) => to)).not.toContain(b1);
  });

  it('is shown in the chat only: the account avatar and the sign-in user stay as they were', async () => {
    const w = await world();
    const [a] = (await w.org('ProfD', 1)) as [string];
    await w.upload(a, png(64, 64));
    expect((await q('SELECT avatar FROM users WHERE id = $1', [a]))[0]?.avatar ?? null).toBeNull();
  });
});

describe('chat profile: resizing and limits', () => {
  it('drops the metadata of the upload and never scales a small photo up', async () => {
    const w = await world();
    const [a] = (await w.org('ProfE', 1)) as [string];
    const input = jpegWithExif(120, 80);
    expect(Buffer.from(input).includes('GPS-SECRET-PLACE')).toBe(true);
    const res = await w.upload(a, input, 'image/jpeg');
    expect(res.status).toBe(200);
    const stored = (await q('SELECT image FROM chat_profile_photos WHERE user_id = $1', [a]))[0]
      ?.image as Buffer;
    expect(stored.includes('GPS-SECRET-PLACE')).toBe(false);
    expect(stored.includes('Exif')).toBe(false);
    const out = jpeg.decode(new Uint8Array(stored), { useTArray: true });
    expect([out.width, out.height]).toEqual([80, 80]);
  });

  it('refuses another type, bytes that are not the declared image, an empty or a broken one', async () => {
    const w = await world();
    const [a] = (await w.org('ProfF', 1)) as [string];
    const gif = new Uint8Array(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'));
    expect((await w.upload(a, gif, 'image/gif')).status).toBe(415);
    expect((await w.upload(a, png(8, 8), 'application/octet-stream')).status).toBe(415);
    const mismatch = await w.upload(a, png(8, 8), 'image/jpeg');
    expect(mismatch.status).toBe(400);
    expect(await jsonOf(mismatch)).toEqual({ error: 'The photo cannot be read' });
    expect((await w.upload(a, new Uint8Array(0))).status).toBe(400);
    const broken = png(16, 16).slice(0, 60);
    expect((await w.upload(a, broken)).status).toBe(400);
    expect(
      (await q('SELECT count(*)::int AS n FROM chat_profile_photos WHERE user_id = $1', [a]))[0]?.n,
    ).toBe(0);
  });

  it('refuses a photo over 5 MB, or over 24 million pixels, with 413', async () => {
    const w = await world();
    const [a] = (await w.org('ProfG', 1)) as [string];
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(png(8, 8));
    const tooBig = await w.upload(a, big);
    expect(tooBig.status).toBe(413);
    expect(await jsonOf(tooBig)).toMatchObject({ maxBytes: 5 * 1024 * 1024 });
    // A PNG whose header claims 6000 x 5000: refused from the header, nothing decoded.
    const claim = png(8, 8);
    const view = new DataView(claim.buffer, claim.byteOffset);
    view.setUint32(16, 6000);
    view.setUint32(20, 5000);
    const many = await w.upload(a, claim);
    expect(many.status).toBe(413);
    expect(await jsonOf(many)).toEqual({ error: 'The photo is too large' });
  });

  it('refuses a signed-out upload with 401 before reading it', async () => {
    const w = await world();
    const res = await createTestApp(w.deps).app.request('/api/chat/profile/photo', {
      method: 'PUT',
      headers: { 'X-Requested-With': 'Plimail', 'content-type': 'image/png' },
      body: png(8, 8),
    });
    expect(res.status).toBe(401);
  });

  it(`allows ${PHOTO_RATE_LIMIT.max} uploads a minute per user`, async () => {
    const w = await world();
    const [a] = (await w.org('ProfH', 1)) as [string];
    for (let i = 0; i < PHOTO_RATE_LIMIT.max; i++) expect((await w.upload(a, png(4, 4))).status).toBe(200);
    const limited = await w.upload(a, png(4, 4));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect(await jsonOf(limited)).toEqual({ error: 'Too many requests', code: 'rate_limited' });
  });
});

describe('chat profile: removal and name', () => {
  it('removes a photo (told once), and leaving the organisation takes it away', async () => {
    const w = await world();
    const [a1, a2] = (await w.org('ProfI', 2)) as [string, string];
    await w.upload(a1, png(32, 32));
    w.sent.length = 0;
    expect(await w.ok(a1, 'DELETE', '/api/chat/profile/photo')).toEqual({ ok: true });
    expect(w.profileEvents()).toHaveLength(2);
    expect((await w.get(a2, `/api/chat/photos/${a1}`)).status).toBe(404);
    w.sent.length = 0;
    expect(await w.ok(a1, 'DELETE', '/api/chat/profile/photo')).toEqual({ ok: true });
    expect(w.profileEvents()).toEqual([]);

    await w.upload(a2, png(32, 32));
    const orgId = w.orgs.get('ProfI') as string;
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${orgId}/members/${a2}`);
    expect(
      (await q('SELECT count(*)::int AS n FROM chat_profile_photos WHERE user_id = $1', [a2]))[0]?.n,
    ).toBe(0);
    await w.ok(w.root, 'PUT', `/api/admin/chat/orgs/${orgId}/members/${a2}`, { role: 'member' });
    expect((await w.ok(a1, 'GET', '/api/chat/profiles')).profiles).toContainEqual({
      userId: a2,
      photoUrl: null,
      customStatus: null,
      jobTitle: null,
      decoration: null,
    });
  });

  it('tells the organisation when a member changes the display name of their account', async () => {
    const w = await world();
    const [a1, a2] = (await w.org('ProfJ', 2)) as [string, string];
    const [b1] = (await w.org('ProfK', 1)) as [string];
    w.sent.length = 0;
    expect(await w.ok(a1, 'PATCH', '/api/auth/profile', { displayName: '  Ann Example ' })).toEqual({
      ok: true,
      displayName: 'Ann Example',
    });
    expect(
      w
        .profileEvents()
        .map(([to]) => to)
        .sort(),
    ).toEqual([a1, a2].sort());
    const { members } = await w.ok(a2, 'GET', '/api/chat/members');
    expect(members.find((m: Row) => m.id === a1)?.displayName).toBe('Ann Example');
    // Someone in no organisation changes theirs: nobody is told.
    w.sent.length = 0;
    const lone = await user('lone');
    await w.ok(lone, 'PATCH', '/api/auth/profile', { displayName: 'Solo' });
    expect(w.profileEvents()).toEqual([]);
    expect(w.profileEvents().map(([to]) => to)).not.toContain(b1);
  });
});

describe('chat profile: custom status and job title', () => {
  const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString();

  it('sets, shows to the organisation only, tells it, and clears', async () => {
    const w = await world();
    const [a1, a2] = (await w.org('StatA', 2)) as [string, string];
    const [b1] = (await w.org('StatB', 1)) as [string];
    const expiresAt = soon();
    const res = await w.call(a1, 'PATCH', '/api/chat/profile', {
      customStatus: { text: "  En vacances\n jusqu'au\u202e 3 janv.  ", emoji: '🏖️', expiresAt },
      jobTitle: ' Gérant ',
    });
    expect(res.status).toBe(200);
    const status = { text: "En vacances jusqu'au 3 janv.", emoji: '🏖️', expiresAt };
    expect((await jsonOf(res)).profile).toEqual({
      userId: a1,
      photoUrl: null,
      customStatus: status,
      jobTitle: 'Gérant',
      decoration: null,
    });
    expect(
      w
        .profileEvents()
        .map(([to]) => to)
        .sort(),
    ).toEqual([a1, a2].sort());

    const { profiles } = await w.ok(a2, 'GET', '/api/chat/profiles');
    expect(profiles).toContainEqual({
      userId: a1,
      photoUrl: null,
      customStatus: status,
      jobTitle: 'Gérant',
      decoration: null,
    });
    const { members } = await w.ok(a2, 'GET', '/api/chat/members');
    expect(members.find((m: { id: string }) => m.id === a1)).toMatchObject({
      customStatus: status,
      jobTitle: 'Gérant',
    });
    // A direct conversation shows it on its peer.
    const { conversation } = await w.ok(a2, 'POST', '/api/chat/directs', { userId: a1 });
    expect(conversation.peer).toMatchObject({ id: a1, customStatus: status, jobTitle: 'Gérant' });
    // Another organisation sees none of it.
    expect(
      (await w.ok(b1, 'GET', '/api/chat/profiles')).profiles.map((p: { userId: string }) => p.userId),
    ).toEqual([b1]);
    expect(w.profileEvents().map(([to]) => to)).not.toContain(b1);

    // The title alone leaves the status; null clears.
    const kept = await w.ok(a1, 'PATCH', '/api/chat/profile', { jobTitle: null });
    expect(kept.profile).toMatchObject({ customStatus: status, jobTitle: null });
    const cleared = await w.ok(a1, 'PATCH', '/api/chat/profile', { customStatus: null });
    expect(cleared.profile).toMatchObject({ customStatus: null, jobTitle: null });
    // An emoji alone, no end.
    const only = await w.ok(a1, 'PATCH', '/api/chat/profile', { customStatus: { emoji: '🇨🇭' } });
    expect(only.profile.customStatus).toEqual({ text: '', emoji: '🇨🇭', expiresAt: null });
  });

  it('does not return a status once it has expired', async () => {
    const w = await world();
    const [a] = (await w.org('StatC', 1)) as [string];
    await w.ok(a, 'PATCH', '/api/chat/profile', {
      customStatus: { text: 'Réunion', expiresAt: soon() },
      jobTitle: 'CEO',
    });
    await q(
      "UPDATE chat_profile_details SET status_expires_at = NOW() - interval '1 minute' WHERE user_id = $1",
      [a],
    );
    const { profiles } = await w.ok(a, 'GET', '/api/chat/profiles');
    expect(profiles[0]).toMatchObject({ customStatus: null, jobTitle: 'CEO' });
    const { members } = await w.ok(a, 'GET', '/api/chat/members');
    expect(members[0]).toMatchObject({ customStatus: null, jobTitle: 'CEO' });
  });

  it('refuses what is past its limits, with a code', async () => {
    const w = await world();
    const [a] = (await w.org('StatD', 1)) as [string];
    const code = async (body: unknown) => {
      const res = await w.call(a, 'PATCH', '/api/chat/profile', body);
      expect(res.status).toBe(400);
      return (await jsonOf(res)).code;
    };
    expect(await code({ customStatus: { text: 'x'.repeat(101) } })).toBe('chat_status_too_long');
    expect(await code({ customStatus: { text: 'ok', emoji: '🏖️🏖️' } })).toBe('chat_status_emoji_invalid');
    expect(await code({ customStatus: { text: 'ok', emoji: 'a' } })).toBe('chat_status_emoji_invalid');
    expect(await code({ customStatus: { text: ' \u200b ', emoji: '' } })).toBe('chat_status_empty');
    expect(
      await code({ customStatus: { text: 'ok', expiresAt: new Date(Date.now() - 1000).toISOString() } }),
    ).toBe('chat_status_expired');
    expect(
      await code({
        customStatus: { text: 'ok', expiresAt: new Date(Date.now() + 366 * 86_400_000).toISOString() },
      }),
    ).toBe('chat_status_expiry_too_far');
    expect(await code({ jobTitle: 'x'.repeat(61) })).toBe('chat_job_title_too_long');
    // The schema's own 400s: nothing to update, a malformed date, a raw string past its bound.
    expect(await code({})).toBeUndefined();
    expect(await code({ customStatus: { text: 'ok', expiresAt: 'tomorrow' } })).toBeUndefined();
    expect(await code({ jobTitle: 'x'.repeat(1001) })).toBeUndefined();
    // 100 graphemes of a combined emoji fit.
    expect(
      (await w.call(a, 'PATCH', '/api/chat/profile', { customStatus: { text: '👨‍👩‍👧'.repeat(100) } }))
        .status,
    ).toBe(200);
    expect(w.profileEvents()).toHaveLength(1);
  });

  it('is for organisation members only: 404 for a user in none', async () => {
    const w = await world();
    const lone = await user('lone');
    const res = await w.call(lone, 'PATCH', '/api/chat/profile', { jobTitle: 'Gérant' });
    expect(res.status).toBe(404);
    expect(await jsonOf(res)).toEqual({ error: 'Not found', code: 'chat_not_found' });
    expect(
      (await q('SELECT count(*)::int AS n FROM chat_profile_details WHERE user_id = $1', [lone]))[0]?.n,
    ).toBe(0);
  });
});
