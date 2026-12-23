import { expect, test } from '@playwright/test';
import { RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { LIVEKIT, PLIMAIL, restart, start, stop } from '../src/docker.ts';
import { LK_HTTP_URL, LK_KEY, LK_SECRET } from '../src/env.ts';
import { Peer, sleep, startPeerServer } from '../src/peers.ts';
import { delayUntil, navigate, openChat, Person, roomView } from '../src/person.ts';
import { type Member, PASSWORD, seedOrg } from '../src/plimail.ts';

// The scenario of lk.spec.ts through the real Plimail (image built from this checkout, real UI, real LiveKit,
// the webhook reaching the API): run-stack.sh. Selectors follow strings.en.ts of the rooms UI.
const tag = Date.now().toString(36);
const lk = new RoomServiceClient(LK_HTTP_URL, LK_KEY, LK_SECRET);
let org: Awaited<ReturnType<typeof seedOrg>>;
let ana: Member;
let ben: Member;
let cleo: Member;
let dan: Member;
let eve: Member;
let n = 0;

test.beforeAll(async () => {
  org = await seedOrg(tag, ['ana', 'ben', 'cleo', 'dan', 'eve']);
  [ana, ben, cleo, dan, eve] = org.members as [Member, Member, Member, Member, Member];
});

/** A new org-wide room made by ana (its creator and manager). */
async function newRoom(access: 'org' | 'members' | 'hidden' = 'org', memberIds: string[] = []) {
  const name = `call ${tag}-${++n}`;
  const res = await ana.api.post('/api/chat/rooms', { data: { name, access, memberIds } });
  expect(res.status()).toBe(201);
  const room = (await res.json()).room as { id: string };
  return { name, id: room.id, lkName: `${org.org.id}.${room.id}` };
}

const people = async (browser: Parameters<typeof Person.open>[0], ms: Member[]) =>
  Promise.all(ms.map((m) => Person.open(browser, m)));

test('1. three members join from the UI and hear each other, a fourth comes and leaves', async ({
  browser,
}) => {
  const log = (m: string) => console.log(`[${new Date().toISOString().slice(17, 23)}] ${m}`);
  log('room');
  const room = await newRoom();
  log('open');
  const [pa, pb, pc] = (await people(browser, [ana, ben, cleo])) as [Person, Person, Person];
  const all = [pa, pb, pc];
  const pd = await Person.open(browser, dan);
  try {
    log('opened');
    for (const p of all)
      await p.join(room.name).catch(async (e) => {
        await p.shot('join-failed');
        throw e;
      });
    log('joined');
    await expect
      .poll(async () => (await lk.listParticipants(room.lkName)).length, { timeout: 30_000 })
      .toBe(3);
    for (const p of all) {
      await expect(p.page.getByRole('list', { name: 'Participants' }).getByRole('listitem')).toHaveCount(3);
      const a = await p.stats();
      await sleep(4000);
      const b = await p.stats();
      expect(b.audioBytes, `${p.m.username} audio bytes`).toBeGreaterThan(a.audioBytes);
      expect(b.audioEnergy, `${p.m.username} audio energy`).toBeGreaterThan(0);
      expect(b.audioLevel, `${p.m.username} audio level`).toBeGreaterThan(0);
    }
    // a 4th joins: everyone receives three streams; then it leaves
    await pd.join(room.name);
    await expect
      .poll(async () => (await lk.listParticipants(room.lkName)).length, { timeout: 30_000 })
      .toBe(4);
    const before = await pa.stats();
    await sleep(3000);
    expect((await pa.stats()).audioBytes).toBeGreaterThan(before.audioBytes);
    await pd.leave();
    await expect
      .poll(async () => (await lk.listParticipants(room.lkName)).length, { timeout: 30_000 })
      .toBe(3);
    await expect(pa.page.getByRole('list', { name: 'Participants' }).getByRole('listitem')).toHaveCount(3);
  } finally {
    await Promise.all([...all, pd].map((p) => p.shot('end')));
    await Promise.all([...all, pd].map((p) => p.close()));
  }
});

// LiveKit being restarted by a test answers with a reset for a moment: that counts as nobody there yet.
const users = (room: { lkName: string }) =>
  lk.listParticipants(room.lkName).then(
    (l) => l.map((p) => p.identity),
    () => [] as string[],
  );
const inRoom = (room: { lkName: string }, n: number) =>
  expect.poll(async () => (await users(room)).length, { timeout: 30_000 }).toBe(n);
const alert = (p: Person, text: string) => p.page.getByText(text);

test('2. screen share from the UI, decoded by the others, stopped, then two at once', async ({ browser }) => {
  const room = await newRoom();
  const [pa, pb, pc] = (await people(browser, [ana, ben, cleo])) as [Person, Person, Person];
  try {
    for (const p of [pa, pb, pc]) await p.join(room.name);
    await inRoom(room, 3);
    await pa.btn('Share screen').click();
    for (const p of [pb, pc]) {
      await expect.poll(async () => (await p.stats()).framesDecoded, { timeout: 30_000 }).toBeGreaterThan(0);
      const a = await p.stats();
      await sleep(3000);
      expect((await p.stats()).framesDecoded).toBeGreaterThan(a.framesDecoded);
    }
    await expect(pb.page.getByRole('region', { name: 'Shared screens' })).toBeVisible();
    await pa.btn('Stop sharing').click();
    await expect(pa.btn('Share screen')).toBeVisible();
    await expect
      .poll(async () => (await roomView(ben.api, room.id)).filter((x) => x.sharingScreen).length, {
        timeout: 15_000,
      })
      .toBe(0);
    // two at once
    await pa.btn('Share screen').click();
    await pc.btn('Share screen').click();
    await expect.poll(async () => (await pb.stats()).videoStreams, { timeout: 30_000 }).toBe(2);
    const a = await pb.stats();
    await sleep(3000);
    expect((await pb.stats()).videoBytes).toBeGreaterThan(a.videoBytes);
    await expect
      .poll(async () => (await roomView(ben.api, room.id)).filter((x) => x.sharingScreen).length, {
        timeout: 15_000,
      })
      .toBe(2);
  } finally {
    await Promise.all([pa, pb, pc].map((p) => p.shot('end')));
    await Promise.all([pa, pb, pc].map((p) => p.close()));
  }
});

test('3. the room list shows who is there, muted and sharing, to someone outside, and how fast', async ({
  browser,
}) => {
  const room = await newRoom();
  const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
  const pd = await Person.open(browser, dan); // outside the call, looks at the list
  const seen = (id: string) => (v: Awaited<ReturnType<typeof roomView>>) => v.some((x) => x.identity === id);
  const mine = (id: string) => (v: Awaited<ReturnType<typeof roomView>>) => v.find((x) => x.identity === id);
  const delays: Record<string, number> = {};
  try {
    delays.join = await delayUntil(
      dan.api,
      room.id,
      () => pa.join(room.name),
      (v) => seen(ana.id)(v),
    );
    await pb.join(room.name);
    // once someone has joined, the list seen from outside never loses them (a reading that skipped rooms
    // LiveKit counts as empty dropped people for up to 24 s)
    const gone: string[] = [];
    for (let i = 0; i < 40; i++) {
      const v = await roomView(dan.api, room.id);
      if (i > 3 && !(seen(ana.id)(v) && seen(ben.id)(v))) gone.push(`${i}s:${v.length}`);
      else if (i <= 3 && !seen(ana.id)(v)) gone.push(`${i}s:${v.length}`);
      await sleep(1000);
    }
    expect(gone, 'nobody who joined vanishes from chat.rooms for 40 s').toEqual([]);
    delays.mute = await delayUntil(
      dan.api,
      room.id,
      () => pa.btn('Mute microphone').click(),
      (v) => mine(ana.id)(v)?.muted === true,
    );
    delays.unmute = await delayUntil(
      dan.api,
      room.id,
      () => pa.btn('Unmute microphone').click(),
      (v) => mine(ana.id)(v)?.muted === false,
    );
    delays.share = await delayUntil(
      dan.api,
      room.id,
      () => pb.btn('Share screen').click(),
      (v) => mine(ben.id)(v)?.sharingScreen === true,
    );
    // the outsider's own page shows the same flags
    const people_ = pd.page.getByRole('list', { name: /person|people/i });
    await expect(people_.getByRole('img', { name: 'Sharing their screen' })).toBeVisible({ timeout: 10_000 });
    delays.stopShare = await delayUntil(
      dan.api,
      room.id,
      () => pb.btn('Stop sharing').click(),
      (v) => mine(ben.id)(v)?.sharingScreen === false,
    );
    delays.leave = await delayUntil(
      dan.api,
      room.id,
      () => pb.leave(),
      (v) => !seen(ben.id)(v),
    );
    for (const [k, v] of Object.entries(delays))
      test.info().annotations.push({ type: 'delay', description: `${k}: ${v} ms` });
    console.log('DELAYS', JSON.stringify(delays));
    expect(delays.mute, 'mute shows within 10 s').toBeLessThan(10_000);
    expect(delays.unmute, 'unmute shows within 10 s').toBeLessThan(10_000);
    for (const k of ['join', 'share', 'stopShare', 'leave'] as const) expect(delays[k], k).toBeLessThan(4000);
  } finally {
    await Promise.all([pa, pb, pd].map((p) => p.shot('end')));
    await Promise.all([pa, pb, pd].map((p) => p.close()));
  }
});

test('4a. a manager mutes and removes someone, who may join again at once', async ({ browser }) => {
  const room = await newRoom();
  const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
  try {
    await pa.join(room.name);
    await pb.join(room.name);
    await inRoom(room, 2);
    // mute by the manager, from the UI of the tile
    await pa.btn(`Actions for ${ben.username}`).click();
    await pa.page.getByRole('menuitem', { name: 'Mute their microphone' }).click();
    await pa.page.keyboard.press('Escape');
    await expect(pb.btn('Unmute microphone')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await roomView(ana.api, room.id)).find((x) => x.identity === ben.id)?.muted, {
        timeout: 15_000,
      })
      .toBe(true);
    await pb.btn('Unmute microphone').click(); // they can open it again themselves
    await expect(pb.btn('Mute microphone')).toBeVisible();
    // removal by the manager
    await pa.btn(`Actions for ${ben.username}`).click();
    await pa.page.getByRole('menuitem', { name: 'Disconnect from the room' }).click();
    await expect(alert(pb, 'A manager removed you from the room.')).toBeVisible({ timeout: 15_000 });
    await inRoom(room, 1);
    // token_revocation on: a plain removal does not block coming back, at once
    const before = pb.joins;
    await pb.page.getByRole('button', { name: 'Join', exact: true }).last().click();
    await pb.connected();
    expect(pb.joins).toBe(before + 1);
    await inRoom(room, 2);
    // leaving, then joining again at once
    await pb.leave();
    await inRoom(room, 1);
    await pb.roomLink(room.name).click();
    await pb.connected();
    await inRoom(room, 2);
  } finally {
    await Promise.all([pa, pb].map((p) => p.shot('end')));
    await Promise.all([pa, pb].map((p) => p.close()));
  }
});

test('4b. room deleted during a call cuts everyone at once', async ({ browser }) => {
  const room = await newRoom();
  const ps = (await people(browser, [ana, ben, cleo])) as [Person, Person, Person];
  try {
    for (const p of ps) await p.join(room.name);
    await inRoom(room, 3);
    const t0 = Date.now();
    expect((await ana.api.delete(`/api/chat/rooms/${room.id}`)).status()).toBe(200);
    // the same event reads "The room was deleted." in the call banner, or "This room no longer exists." when the
    // page had already lost the room from its list: both are right, the second is only worded differently
    for (const p of ps)
      await expect(
        p.page.getByText(/The room was deleted\.|This room no longer exists\./).first(),
      ).toBeVisible({ timeout: 10_000 });
    test.info().annotations.push({ type: 'delay', description: `delete: all out in ${Date.now() - t0} ms` });
    await expect.poll(async () => (await lk.listRooms([room.lkName])).length, { timeout: 10_000 }).toBe(0);
  } finally {
    await Promise.all(ps.map((p) => p.shot('end')));
    await Promise.all(ps.map((p) => p.close()));
  }
});

test('4c. access removed during a call: out at once, no way back on the live token', async ({ browser }) => {
  const room = await newRoom();
  const [pa, pc] = (await people(browser, [ana, cleo])) as [Person, Person];
  const server = await startPeerServer();
  try {
    await pa.join(room.name);
    await pc.join(room.name);
    await inRoom(room, 2);
    const live = pc.tokens.at(-1);
    expect(live, 'the page asked for a token').toBeTruthy();
    // ana narrows the room to herself
    const patch = await ana.api.patch(`/api/chat/rooms/${room.id}`, {
      data: { access: 'members', memberIds: [ana.id] },
    });
    expect(patch.status()).toBe(200);
    await expect.poll(async () => (await users(room)).includes(cleo.id), { timeout: 5_000 }).toBe(false);
    // the UI cannot rejoin
    expect((await cleo.api.post(`/api/chat/rooms/${room.id}/join`)).status()).toBe(403);
    // the live token (not yet expired) does not bring her back: refused at once, or thrown out within seconds
    const peer = await Peer.open(browser, server.url, 'replay');
    let refused = false;
    await peer.join(live?.url ?? '', live?.token ?? '', false).catch(() => {
      refused = true;
    });
    if (!refused) {
      await expect.poll(async () => (await users(room)).includes(cleo.id), { timeout: 15_000 }).toBe(false);
      test.info().annotations.push({
        type: 'note',
        description: 'replayed token accepted by LiveKit, then removed by the API',
      });
    }
    await sleep(2000);
    expect(await users(room)).not.toContain(cleo.id);
    await peer.close();
  } finally {
    await Promise.all([pa, pc].map((p) => p.shot('end')));
    await Promise.all([pa, pc].map((p) => p.close()));
    await server.close();
  }
});

test('4d. a user removed from the organisation during a call is out at once', async ({ browser }) => {
  const room = await newRoom();
  const [pa, pe] = (await people(browser, [ana, eve])) as [Person, Person];
  try {
    await pa.join(room.name);
    await pe.join(room.name);
    await inRoom(room, 2);
    const res = await org.admin.delete(`/api/admin/chat/orgs/${org.org.id}/members/${eve.id}`);
    expect(res.status()).toBe(200);
    await expect.poll(async () => (await users(room)).includes(eve.id), { timeout: 5_000 }).toBe(false);
    expect((await eve.api.post(`/api/chat/rooms/${room.id}/join`)).status()).toBe(404);
    await org.admin.put(`/api/admin/chat/orgs/${org.org.id}/members/${eve.id}`, { data: { role: 'member' } });
  } finally {
    await Promise.all([pa, pe].map((p) => p.shot('end')));
    await Promise.all([pa, pe].map((p) => p.close()));
  }
});

test('5a. LiveKit restarted during a call: the clients reconnect and the audio flows again', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const room = await newRoom();
  const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
  try {
    await pa.join(room.name);
    await pb.join(room.name);
    await inRoom(room, 2);
    const joins = [pa.joins, pb.joins];
    expect(await restart(LIVEKIT())).toBe(204);
    await expect(pa.page.getByRole('status').filter({ hasText: /Reconnecting|Connected/ })).toBeVisible();
    await inRoom(room, 2).catch(async (e) => {
      await Promise.all([pa, pb].map((p) => p.shot('after-restart')));
      throw e;
    });
    for (const p of [pa, pb]) {
      await p.connected();
      await expect(p.btn('Mute microphone'), `${p.m.username}'s microphone is open again`).toBeVisible();
      const a = await p.stats();
      await sleep(4000);
      expect((await p.stats()).audioBytes, `${p.m.username} audio after the restart`).toBeGreaterThan(
        a.audioBytes,
      );
    }
    test.info().annotations.push({
      type: 'note',
      description: `join calls after the restart: ${pa.joins - (joins[0] ?? 0)}, ${pb.joins - (joins[1] ?? 0)}`,
    });
    // the API sees them again (webhook or reading)
    await expect.poll(async () => (await roomView(dan.api, room.id)).length, { timeout: 30_000 }).toBe(2);
  } finally {
    await Promise.all([pa, pb].map((p) => p.shot('end')));
    await Promise.all([pa, pb].map((p) => p.close()));
  }
});

test('5b. the API restarted during a call: nobody is thrown out', async ({ browser }) => {
  test.setTimeout(240_000);
  const room = await newRoom();
  const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
  try {
    await pa.join(room.name);
    await pb.join(room.name);
    await inRoom(room, 2);
    expect(await restart(PLIMAIL())).toBe(204);
    await expect
      .poll(async () => (await dan.api.get('/api/health').catch(() => null))?.status(), { timeout: 90_000 })
      .toBe(200);
    // longer than two readings: an honest person with a session must stay
    await sleep(16_000);
    expect(await users(room)).toEqual(expect.arrayContaining([ana.id, ben.id]));
    await expect.poll(async () => (await roomView(dan.api, room.id)).length, { timeout: 30_000 }).toBe(2);
    for (const p of [pa, pb]) {
      const a = await p.stats();
      await sleep(3000);
      expect((await p.stats()).audioBytes).toBeGreaterThan(a.audioBytes);
    }
    const parts = await lk.listParticipants(room.lkName);
    for (const x of parts) expect(x.attributes.s, `${x.identity} carries the session attribute`).toBeTruthy();
  } finally {
    await Promise.all([pa, pb].map((p) => p.shot('end')));
    await Promise.all([pa, pb].map((p) => p.close()));
  }
});

test('5c. LiveKit down: the chat works and joining says so; it works again after', async ({ browser }) => {
  test.setTimeout(180_000);
  const room = await newRoom();
  const pa = await Person.open(browser, ana);
  try {
    expect(await stop(LIVEKIT())).toBe(204);
    const list = await ana.api.get('/api/chat/rooms');
    expect(list.status()).toBe(200);
    expect((await ana.api.get('/api/chat/conversations')).status()).toBe(200);
    expect((await ana.api.get('/api/chat/me')).status()).toBe(200);
    await pa.roomLink(room.name).click();
    await expect(alert(pa, 'The audio server does not answer. Try again in a moment.')).toBeVisible({
      timeout: 30_000,
    });
    expect(await start(LIVEKIT())).toBe(204);
    await sleep(8000); // the API waits a few seconds after a failure before asking again
    await pa.page.getByRole('button', { name: 'Join', exact: true }).last().click();
    await pa.connected();
    await inRoom(room, 1);
  } finally {
    await pa.shot('end');
    await pa.close();
    await start(LIVEKIT()).catch(() => {});
  }
});

test('6a. the call goes on while navigating mail and calendar', async ({ browser }) => {
  const room = await newRoom();
  const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
  try {
    await pa.join(room.name);
    await pb.join(room.name);
    await inRoom(room, 2);
    for (const to of ['/mail', '/calendar', '/contacts', '/settings']) {
      await navigate(pa.page, to);
      await expect(pa.page).toHaveURL(new RegExp(`${to}`));
      await sleep(1500);
      // The navigation is also shown in a dialog on a narrow page: the same dock twice.
      await expect(pa.page.getByRole('region', { name: 'Call in progress' }).first()).toBeVisible();
    }
    const a = await pa.stats();
    await sleep(3000);
    expect((await pa.stats()).audioBytes).toBeGreaterThan(a.audioBytes);
    expect(await users(room)).toContain(ana.id);
    expect(pa.joins).toBe(1); // navigation never rejoined
  } finally {
    await Promise.all([pa, pb].map((p) => p.shot('end')));
    await Promise.all([pa, pb].map((p) => p.close()));
  }
});

test('6b. signing out from the menu ends the call', async ({ browser }) => {
  const room = await newRoom();
  const pa = await Person.open(browser, ana);
  try {
    await pa.join(room.name);
    await inRoom(room, 1);
    await pa.page
      .getByRole('button', { name: new RegExp(ana.username) })
      .first()
      .click();
    await pa.page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect.poll(async () => (await users(room)).length, { timeout: 10_000 }).toBe(0);
  } finally {
    await pa.shot('end');
    await pa.close();
  }
});

test('6c. the same user in a second tab takes the call over, without a loop', async ({ browser }) => {
  const room = await newRoom();
  const other = await newRoom();
  const pa = await Person.open(browser, ana);
  const tab2 = await pa.context.newPage();
  pa.watch(tab2);
  try {
    await pa.join(room.name);
    await inRoom(room, 1);
    await tab2.goto('/');
    await openChat(tab2);
    await tab2.getByRole('link', { name: other.name }).first().click();
    await pa.connected(tab2);
    await expect(alert(pa, 'You entered a room from another device.')).toBeVisible({ timeout: 6_000 });
    const joins = pa.joins;
    await sleep(20_000); // a loop would show as more joins
    expect(pa.joins, 'no reconnect loop between the tabs').toBe(joins);
    expect(await users(room)).toEqual([]);
    expect(await users(other)).toEqual([ana.id]);
  } finally {
    await pa.shot('end');
    await pa.close();
  }
});

test('7. the voice note recorder opens the microphone with the new header', async ({ browser }) => {
  const team = await ana.api.post('/api/chat/teams', {
    data: { name: `notes ${tag}`, memberIds: [ana.id, ben.id] },
  });
  expect(team.status()).toBeLessThan(300);
  const pa = await Person.open(browser, ana);
  try {
    const res = await pa.page.request.get('/api/health');
    expect(res.headers()['permissions-policy'] ?? '').toMatch(/microphone=\(self\)/);
    await pa.page
      .getByRole('link', { name: `notes ${tag}` })
      .first()
      .click();
    await pa.page.getByRole('button', { name: 'Record a voice note' }).click();
    await expect(pa.page.getByRole('timer', { name: 'Recording' })).toBeVisible({ timeout: 15_000 });
    await expect(pa.page.getByText('Recording could not start.')).toHaveCount(0);
    await sleep(1500);
    await pa.page.getByRole('button', { name: 'Stop recording' }).click();
    await expect(pa.page.locator('audio').first()).toBeVisible({ timeout: 15_000 });
  } finally {
    await pa.shot('end');
    await pa.close();
  }
});

test("8. a call ends with its session, and the same user's other session is untouched", async ({
  browser,
}) => {
  const ending = [
    {
      name: 'logout by API',
      end: async (p: Person) => {
        expect(
          (
            await p.page.request.post('/api/auth/logout', { headers: { 'X-Requested-With': 'Plimail' } })
          ).ok(),
        ).toBe(true);
      },
    },
    {
      name: 'revoked from another browser',
      end: async (_p: Person, other: Awaited<ReturnType<typeof Person.open>>) => {
        const list = (await (await other.page.request.get('/api/auth/sessions')).json()).sessions as {
          id: string;
          current: boolean;
        }[];
        for (const s of list.filter((x) => !x.current)) {
          await other.page.request.delete(`/api/auth/sessions/${s.id}`, {
            headers: { 'X-Requested-With': 'Plimail' },
          });
        }
      },
    },
    {
      name: 'password changed',
      end: async (_p: Person, other: Awaited<ReturnType<typeof Person.open>>) => {
        const res = await other.page.request.post('/api/auth/password', {
          headers: { 'X-Requested-With': 'Plimail' },
          data: { currentPassword: PASSWORD, newPassword: `${PASSWORD}x` },
        });
        expect(res.status()).toBe(200);
        // put it back so the next case can sign in (the password change ended every other session)
        await other.page.request.post('/api/auth/password', {
          headers: { 'X-Requested-With': 'Plimail' },
          data: { currentPassword: `${PASSWORD}x`, newPassword: PASSWORD },
        });
      },
    },
  ] as const;
  for (const e of ending) {
    const room = await newRoom();
    const pa = await Person.open(browser, ben); // the one in the call
    const other = await Person.open(browser, ben); // the same user's other session
    try {
      await pa.join(room.name);
      await inRoom(room, 1);
      await e.end(pa, other);
      await expect.poll(async () => (await users(room)).length, { timeout: 10_000 }).toBe(0);
      if (e.name !== 'password changed') {
        // the other session lives on and can call
        expect((await other.page.request.get('/api/chat/me')).status()).toBe(200);
        await other.join(room.name);
        await inRoom(room, 1);
      }
    } finally {
      await pa.shot(`end-${e.name.replace(/ /g, '-')}`);
      await pa.close();
      await other.close();
    }
  }
});

// Evidence run for the wrong-removal hunt: ROOMS_LOOP=15 joins three members with fresh sessions, 15 times, and
// keeps a one-second timeline of who LiveKit holds. Off by default.
const loops = Number(process.env.ROOMS_LOOP ?? 0);
test('9. join loop: nobody is removed without a reason', async ({ browser }) => {
  test.skip(loops === 0, 'set ROOMS_LOOP=15');
  test.setTimeout(loops * 60_000);
  const nm = new Map([ana, ben, cleo].map((m) => [m.id, m.username.split('-')[0]]));
  for (let i = 0; i < loops; i++) {
    const room = await newRoom();
    const ps = (await people(browser, [ana, ben, cleo])) as [Person, Person, Person];
    const t0 = Date.now();
    const line: string[] = [];
    const tick = setInterval(async () => {
      const l = await lk.listParticipants(room.lkName).catch(() => []);
      line.push(
        `${Date.now() - t0}ms[${new Date().toISOString().slice(11, 23)}] ${l.map((x) => nm.get(x.identity)).join(',')}`,
      );
    }, 1000);
    try {
      for (const p of ps) await p.join(room.name);
      await sleep(14_000);
      const got = await users(room);
      const ui = await Promise.all(
        ps.map((p) => p.page.getByText('A manager removed you from the room.').count()),
      );
      console.log(
        `LOOP ${i + 1}/${loops} room=${room.id} in LiveKit: ${got.length}, removed banners: ${ui.join('')}`,
      );
      if (got.length !== 3 || ui.some((n) => n > 0)) {
        console.log(`LOOP-FAIL ${i + 1} room=${room.id} org=${org.org.id}\n${line.join('\n')}`);
        await Promise.all(ps.map((p) => p.shot(`loop${i + 1}`)));
      }
      expect(got.length, `loop ${i + 1}`).toBe(3);
    } finally {
      clearInterval(tick);
      // sign-outs of the same users between rounds (every other round), as the old sessions' late events would hit them
      if (i % 2 === 0)
        await Promise.all(
          ps.map((p) =>
            p.page.request
              .post('/api/auth/logout', { headers: { 'X-Requested-With': 'Plimail' } })
              .catch(() => {}),
          ),
        );
      await Promise.all(ps.map((p) => p.close()));
    }
  }
});

test('10. muting or deafening while the microphone permission is pending never leaves an open microphone', async ({
  browser,
}) => {
  for (const action of [
    { name: 'mute', button: 'Mute microphone' },
    { name: 'deafen', button: 'Deafen' },
  ]) {
    const room = await newRoom();
    const pa = await Person.open(browser, ana, true); // getUserMedia stays pending
    const pb = await Person.open(browser, ben);
    try {
      await pa.join(room.name);
      await pb.join(room.name);
      await inRoom(room, 2);
      await pa.btn(action.button).click();
      await sleep(500);
      await pa.page.evaluate(() => (window as unknown as { __gumRelease: () => void }).__gumRelease());
      await sleep(3000);
      const a = await pb.stats();
      await sleep(4000);
      const b = await pb.stats();
      const mic = (await lk.listParticipants(room.lkName))
        .find((x) => x.identity === ana.id)
        ?.tracks.filter((t) => t.source === TrackSource.MICROPHONE);
      test.info().annotations.push({
        type: 'note',
        description: `${action.name}: ana's microphone tracks in LiveKit: ${JSON.stringify(mic?.map((t) => ({ muted: t.muted })))}`,
      });
      expect(
        mic?.filter((t) => !t.muted) ?? [],
        `${action.name}: no open microphone in LiveKit`,
      ).toHaveLength(0);
      // on the receiving side: no audio energy arrives from ana
      expect(b.audioEnergy - a.audioEnergy, `${action.name}: audio energy that reached ben`).toBeLessThan(
        0.0001,
      );
    } finally {
      await Promise.all([pa, pb].map((p) => p.shot(`end-${action.name}`)));
      await Promise.all([pa, pb].map((p) => p.close()));
    }
  }
});

test('11. the default microphone can be chosen again', async ({ browser }) => {
  const room = await newRoom();
  const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
  try {
    await pa.join(room.name);
    await pb.join(room.name);
    await inRoom(room, 2);
    await pa.btn('Microphone and speakers').click();
    const select = pa.page.locator('select').first();
    await expect
      .poll(async () => await select.locator('option').count(), { timeout: 10_000 })
      .toBeGreaterThan(1);
    const options = await select
      .locator('option')
      .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    const real = options.find((v) => v !== '' && v !== 'default');
    expect(real, 'the fake device is listed').toBeTruthy();
    const hears = async (why: string) => {
      const a = await pb.stats();
      await sleep(4000);
      const b = await pb.stats();
      expect(b.audioBytes, `${why}: bytes`).toBeGreaterThan(a.audioBytes);
      expect(b.audioEnergy, `${why}: energy`).toBeGreaterThan(a.audioEnergy);
    };
    await hears('before');
    await select.selectOption(real ?? '');
    await hears('on a chosen device');
    await select.selectOption('');
    await expect(select).toHaveValue('');
    await hears('back on the default');
    expect(await pa.page.getByText('The microphone does not start.').count()).toBe(0);
  } finally {
    await Promise.all([pa, pb].map((p) => p.shot('end')));
    await Promise.all([pa, pb].map((p) => p.close()));
  }
});

test('12. a full reconnect keeps the microphone state: open, muted, deafened, as the receiving side sees it', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  for (const state of ['open', 'muted', 'deafened'] as const) {
    const room = await newRoom();
    const [pa, pb] = (await people(browser, [ana, ben])) as [Person, Person];
    const sees = async () => {
      const a = await pb.stats();
      await sleep(4000);
      const b = await pb.stats();
      return b.audioEnergy - a.audioEnergy;
    };
    try {
      await pa.join(room.name);
      await pb.join(room.name);
      await inRoom(room, 2);
      if (state === 'muted') await pa.btn('Mute microphone').click();
      if (state === 'deafened') await pa.btn('Deafen').click();
      const label =
        state === 'open' ? 'Mute microphone' : state === 'muted' ? 'Unmute microphone' : 'Undeafen';
      await expect(pa.btn(label).first()).toBeVisible();
      const before = await sees();
      if (state === 'open') expect(before, 'ben hears ana before').toBeGreaterThan(0.001);
      else expect(before, `ben hears nothing from ana (${state}) before`).toBeLessThan(0.0001);
      expect(await restart(LIVEKIT())).toBe(204);
      await inRoom(room, 2);
      for (const p of [pa, pb]) await p.connected();
      await expect(pa.btn(label).first(), `ana still ${state} after the reconnect`).toBeVisible();
      const mic = (await lk.listParticipants(room.lkName))
        .find((x) => x.identity === ana.id)
        ?.tracks.filter((t) => t.source === TrackSource.MICROPHONE);
      test.info().annotations.push({
        type: 'note',
        description: `${state}: ana's microphone tracks in LiveKit after: ${JSON.stringify(mic?.map((t) => ({ muted: t.muted })))}`,
      });
      if (state === 'open') {
        expect(
          mic?.some((t) => !t.muted),
          'ana has an open microphone track',
        ).toBe(true);
        expect(await sees(), 'ben hears ana after the reconnect').toBeGreaterThan(0.001);
      } else {
        expect(mic?.filter((t) => !t.muted) ?? [], `no open microphone (${state})`).toHaveLength(0);
        expect(await sees(), `ben hears nothing from ana (${state}) after`).toBeLessThan(0.0001);
      }
      if (state === 'deafened') {
        const vol = await pa.page.evaluate(() =>
          [...document.querySelectorAll('audio')].map((a) => a.volume),
        );
        expect(
          vol.every((v) => v === 0),
          `ana's playback stays at zero after the reconnect: ${vol}`,
        ).toBe(true);
      }
    } finally {
      await Promise.all([pa, pb].map((p) => p.shot(`end-${state}`)));
      await Promise.all([pa, pb].map((p) => p.close()));
    }
  }
});
