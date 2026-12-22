import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { type CDPSession, chromium, expect, type Page, test } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { LIVEKIT, memoryMB, PLIMAIL } from '../src/docker.ts';
import { LK_HTTP_URL, LK_KEY, LK_SECRET } from '../src/env.ts';
import { Peer, sleep, startPeerServer } from '../src/peers.ts';
import { Person, roomView } from '../src/person.ts';
import { type Member, seedOrg } from '../src/plimail.ts';

// One long call with three members, on the real stack (run-dev.sh up, then run-long.sh up: cleo's browser runs as
// its own uid so its network can be cut without touching the others). LiveKit v1.14.1 sends every client a fresh
// token when it joins and every 5 minutes after (roomservice.go: tokenRefreshInterval, valid for 10 minutes), so
// ROOMS_LONG minutes (default 16) cover three refreshes and the 60 s join token is long dead.
const MINUTES = Number(process.env.ROOMS_LONG ?? 16);
const REMOTE = process.env.ROOMS_REMOTE ?? 'ws://127.0.0.1:3010/remote';
const CUT = process.env.ROOMS_CUT ?? './run-long.sh';
const lk = new RoomServiceClient(LK_HTTP_URL, LK_KEY, LK_SECRET);
const tag = Date.now().toString(36);

const require_ = createRequire(import.meta.url);
const protocol = require_(
  require_.resolve('@livekit/protocol', { paths: [dirname(require_.resolve('livekit-client'))] }),
) as { SignalResponse: { fromBinary(b: Uint8Array): { message: { case?: string; value?: unknown } } } };

const sh = async (cmd: string) => {
  const { execFileSync } = await import('node:child_process');
  return execFileSync('sh', ['-c', cmd], { encoding: 'utf8' });
};
const stamp = (t0: number) => `${Math.round((Date.now() - t0) / 1000)}s`;
const jwtExp = (token: string) => {
  const exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()).exp as number;
  return Math.round(exp - Date.now() / 1000);
};

/** Token refreshes the LiveKit server pushed to a page, read from its signalling WebSocket. */
function watchRefresh(page: Page, into: { at: number; ttl: number; token: string }[]) {
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => {
      if (typeof f.payload === 'string') return;
      try {
        const m = protocol.SignalResponse.fromBinary(f.payload).message;
        if (m.case === 'refreshToken') {
          const token = m.value as string;
          into.push({ at: Date.now(), ttl: jwtExp(token), token });
        }
      } catch {}
    });
  });
}

const heapMB = async (cdp: CDPSession) => {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Math.round(((metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0) / 1048576) * 10) / 10;
};

test(`long call: ${MINUTES} min with three people, then the network of one is cut`, async ({ browser }) => {
  test.setTimeout((MINUTES + 25) * 60_000);
  const org = await seedOrg(tag, ['ana', 'ben', 'cleo', 'dan']);
  const [ana, ben, cleo, dan] = org.members as [Member, Member, Member, Member];
  const name = `long ${tag}`;
  const made = await ana.api.post('/api/chat/rooms', { data: { name, access: 'org', memberIds: [] } });
  expect(made.status()).toBe(201);
  const roomId = ((await made.json()).room as { id: string }).id;
  const lkName = `${org.org.id}.${roomId}`;
  const server = await startPeerServer();

  const remote = await chromium.connect(REMOTE);
  const pa = await Person.open(browser, ana);
  const pb = await Person.open(browser, ben);
  const pc = await Person.open(remote, cleo);
  const all = [pa, pb, pc];
  const refreshes = new Map<Person, { at: number; ttl: number; token: string }[]>();
  const cdps = new Map<Person, CDPSession>();
  for (const p of all) {
    const list: { at: number; ttl: number; token: string }[] = [];
    refreshes.set(p, list);
    watchRefresh(p.page, list);
    cdps.set(p, await p.context.newCDPSession(p.page));
    await cdps.get(p)?.send('Performance.enable');
  }
  const out: string[] = [];
  const note = (m: string) => {
    out.push(m);
    console.log(m);
  };
  const lkView = async () =>
    (await lk.listParticipants(lkName)).map((p) => ({ id: p.identity, s: p.attributes?.s }));
  const alerts = (p: Person) => p.page.getByRole('alert').count();
  const audio = async (p: Person) => (await p.stats()).audioBytes;
  const hearing = async (ps: Person[], what: string) => {
    const before = await Promise.all(ps.map(audio));
    await sleep(4000);
    const after = await Promise.all(ps.map(audio));
    ps.forEach((p, i) => {
      expect(after[i] ?? 0, `${p.m.username} hears audio (${what})`).toBeGreaterThan((before[i] ?? 0) + 2000);
    });
  };

  try {
    for (const p of all) await p.join(name);
    const t0 = Date.now();
    await expect.poll(async () => (await lkView()).length, { timeout: 30_000 }).toBe(3);
    const joins0 = all.map((p) => p.joins);
    const samples: { t: string; heap: number[]; api: number; lk: number }[] = [];
    note(`joined, ${all.map((p) => `${p.m.username}:${p.joins}`).join(' ')} join call(s)`);

    // 1. the call itself
    let next = 0;
    while (Date.now() - t0 < MINUTES * 60_000) {
      const view = await lkView();
      expect(view.length, `LiveKit still holds 3 at ${stamp(t0)}`).toBe(3);
      for (const v of view) expect(v.s, `participant attribute s of ${v.id} at ${stamp(t0)}`).toBeTruthy();
      const api = await roomView(dan.api, roomId);
      expect(api.length, `chat.rooms lists 3 at ${stamp(t0)}`).toBe(3);
      for (const p of all) expect(await alerts(p), `${p.m.username} has no banner at ${stamp(t0)}`).toBe(0);
      await hearing(all, stamp(t0));
      if (Date.now() >= next) {
        const heap = await Promise.all(all.map((p) => heapMB(cdps.get(p) as CDPSession)));
        const s = { t: stamp(t0), heap, api: await memoryMB(PLIMAIL()), lk: await memoryMB(LIVEKIT()) };
        samples.push(s);
        note(`t=${s.t} heap(MB) ana/ben/cleo=${heap.join('/')} api=${s.api}MB livekit=${s.lk}MB`);
        next = Date.now() + 60_000;
      }
      await sleep(20_000);
    }
    expect(
      all.map((p) => p.joins),
      'nobody asked for a new join token',
    ).toEqual(joins0);
    for (const p of all) {
      const r = refreshes.get(p) ?? [];
      note(
        `${p.m.username}: ${r.length} refreshed token(s), lifetimes ${r.map((x) => `${x.ttl}s`).join(',')}`,
      );
      expect(r.length, `${p.m.username} was sent refreshed tokens`).toBeGreaterThanOrEqual(
        Math.floor(MINUTES / 5),
      );
    }
    const first = samples[0];
    const last = samples.at(-1);
    if (first && last) {
      note(
        `growth over the call: heap ${first.heap.join('/')} -> ${last.heap.join('/')} MB, api ${first.api} -> ${last.api} MB, livekit ${first.lk} -> ${last.lk} MB`,
      );
    }

    // 2. cleo loses the network: 10 s (quick reconnect, same session)
    const cleoJoins = pc.joins;
    await sh(`${CUT} cut`);
    note(`t=${stamp(t0)} cleo cut for 10 s`);
    await sleep(10_000);
    await sh(`${CUT} heal`);
    await pc.connected();
    await expect.poll(async () => (await lkView()).length, { timeout: 30_000 }).toBe(3);
    await expect(pc.btn('Mute microphone'), 'cleo mic open after 10 s').toBeVisible();
    await hearing(all, 'after the 10 s cut');
    note(`10 s cut: back, join calls ${pc.joins - cleoJoins}, banners ${await alerts(pc)}`);

    // 3. 40 s: past the signalling timeout, a full reconnect with the refreshed token
    await sh(`${CUT} cut`);
    note(`t=${stamp(t0)} cleo cut for 40 s`);
    await sleep(40_000);
    await sh(`${CUT} heal`);
    note(
      `cleo status after heal: ${await pc.page
        .getByRole('status')
        .allInnerTexts()
        .then((t) => t.join('|'))}`,
    );
    await expect
      .poll(async () => (await lkView()).some((v) => v.id === cleo.id), { timeout: 90_000 })
      .toBe(true);
    await pc.connected();
    await expect.poll(async () => (await lkView()).length, { timeout: 30_000 }).toBe(3);
    const mic = await lk.listParticipants(lkName).then((l) => l.find((x) => x.identity === cleo.id));
    note(
      `40 s cut: back, join calls ${pc.joins - cleoJoins}, banner(s) ${await alerts(pc)}, mic button "${
        (await pc
          .btn(/microphone/i)
          .first()
          .getAttribute('aria-label')) ?? ''
      }", tracks ${mic?.tracks.map((x) => `${x.type}:${x.muted ? 'muted' : 'live'}`).join(',')}`,
    );
    await expect(pc.btn('Mute microphone'), 'cleo mic open after 40 s (bug 5a)').toBeVisible();
    await hearing(all, 'after the 40 s cut');

    // 4. cut again, revoke during the cut, heal: he must not come back
    const live = refreshes.get(pc)?.at(-1)?.token ?? '';
    await sh(`${CUT} cut`);
    note(`t=${stamp(t0)} cleo cut again, access revoked meanwhile`);
    const patch = await ana.api.patch(`/api/chat/rooms/${roomId}`, {
      data: { access: 'members', memberIds: [ana.id, ben.id] },
    });
    expect(patch.status()).toBe(200);
    await expect
      .poll(async () => (await lkView()).some((v) => v.id === cleo.id), { timeout: 20_000 })
      .toBe(false);
    note('LiveKit no longer holds cleo while he is offline');
    await sleep(15_000);
    await sh(`${CUT} heal`);
    await sleep(30_000);
    expect(
      (await lkView()).map((v) => v.id),
      'cleo stays out after the network is back',
    ).not.toContain(cleo.id);
    expect((await roomView(ana.api, roomId)).length, 'chat.rooms lists the two left').toBe(2);
    expect((await cleo.api.post(`/api/chat/rooms/${roomId}/join`)).status(), 'API refuses cleo').toBe(403);
    note(
      `cleo's page: ${(await pc.page.getByRole('status').allInnerTexts()).join('|')} ${(await pc.page.getByRole('alert').allInnerTexts()).join('|')}`,
    );
    await pc.shot('revoked');
    // his last refreshed token, replayed from a clean browser
    const peer = await Peer.open(browser, server.url, 'replay');
    const refused = await peer.join(pc.tokens.at(-1)?.url ?? '', live, false).then(
      () => false,
      () => true,
    );
    if (!refused) {
      await expect
        .poll(async () => (await lkView()).some((v) => v.id === cleo.id), { timeout: 15_000 })
        .toBe(false);
      note('replayed refreshed token: accepted by LiveKit, removed by the API within 15 s');
    } else note('replayed refreshed token: refused by LiveKit');
    await sleep(2000);
    expect((await lkView()).map((v) => v.id)).not.toContain(cleo.id);
    await peer.close();
    await hearing([pa, pb], 'the two left');
    test.info().annotations.push({ type: 'long', description: out.join('\n') });
  } finally {
    await Promise.all(all.map((p) => p.shot('end')));
    await sh(`${CUT} heal`).catch(() => {});
    await Promise.all(all.map((p) => p.close().catch(() => {})));
    await remote.close().catch(() => {});
    await server.close();
  }
});
