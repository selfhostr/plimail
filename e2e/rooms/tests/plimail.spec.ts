import { expect, test } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { LK_HTTP_URL, LK_KEY, LK_SECRET } from '../src/env.ts';
import { sleep } from '../src/peers.ts';
import { BASE_URL, PC_HOOK, received, seedOrg, signInUi } from '../src/plimail.ts';

// The same scenario as lk.spec.ts through the real Plimail: an API with LIVEKIT_* pointing at the lab LiveKit
// (lab/livekit/compose.yml, with LK_WEBHOOK_URL set to the API), the web build, three members of one organisation.
// Selectors follow the English strings of the rooms UI (apps/web/src/screens/chat/strings.en.ts, `rooms`).
// Run: PLIMAIL_URL=http://<host>:<port> ROOMS_INSECURE_ORIGINS=<same> pnpm --filter @plimail/e2e-rooms test:plimail
const tag = Date.now().toString(36);
const roomName = `call ${tag}`;
const lk = new RoomServiceClient(LK_HTTP_URL, LK_KEY, LK_SECRET);

test('three members of one organisation talk in a room, one shares the screen, a manager removes one', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { members, outsider } = await seedOrg(tag, ['ana', 'ben', 'cleo']);
  const [ana, ben, cleo] = members as [
    (typeof members)[number],
    (typeof members)[number],
    (typeof members)[number],
  ];

  // Ana creates the room (the creator manages it).
  const created = await ana.api.post('/api/chat/rooms', { data: { name: roomName, access: 'org' } });
  expect(created.status()).toBe(201);
  const room = (await created.json()).room as { id: string };

  // Access rules, from the API: an outsider never learns the room exists.
  expect((await outsider.api.post(`/api/chat/rooms/${room.id}/join`)).status()).toBe(404);
  const vip = await ana.api.post('/api/chat/rooms', {
    data: { name: `vip ${tag}`, access: 'hidden', memberIds: [ben.id] },
  });
  const vipId = ((await vip.json()).room as { id: string }).id;
  expect((await cleo.api.post(`/api/chat/rooms/${vipId}/join`)).status()).toBe(404);
  const members_ = await ana.api.post('/api/chat/rooms', {
    data: { name: `closed ${tag}`, access: 'members', memberIds: [ben.id] },
  });
  const closedId = ((await members_.json()).room as { id: string }).id;
  const denied = await cleo.api.post(`/api/chat/rooms/${closedId}/join`);
  expect(denied.status()).toBe(403);
  expect((await denied.json()).code).toBe('chat_room_forbidden');
  const ok = await ben.api.post(`/api/chat/rooms/${room.id}/join`);
  expect(ok.status()).toBe(200);
  expect((await ok.json()).identity).toBe(ben.id);

  // The three join from the UI.
  const pages = [];
  for (const m of members) {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      permissions: ['microphone'],
      locale: 'en-US',
    });
    await context.addInitScript(PC_HOOK);
    const page = await context.newPage();
    await signInUi(page, m.username);
    await page.goto('/chat');
    await page.getByText(roomName, { exact: true }).first().click();
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 60_000 });
    pages.push(page);
  }
  const [pa, pb, pc] = pages as [(typeof pages)[number], (typeof pages)[number], (typeof pages)[number]];

  // Everyone is in the room, according to LiveKit and to the API (fed by the webhooks).
  await expect
    .poll(async () => (await lk.listParticipants(`${await org(ana)}.${room.id}`)).length, { timeout: 30_000 })
    .toBe(3);
  await expect
    .poll(
      async () => {
        const rooms = (await (await ana.api.get('/api/chat/rooms')).json()).rooms as {
          id: string;
          participants: unknown[];
        }[];
        return rooms.find((r) => r.id === room.id)?.participants.length;
      },
      { timeout: 30_000 },
    )
    .toBe(3);
  for (const p of pages)
    await expect(p.getByRole('list', { name: 'Participants' }).getByRole('listitem')).toHaveCount(3);

  // Audio really received by each: bytes and energy grow (two remote microphones each).
  for (const p of pages) {
    const a = await received(p);
    await sleep(4000);
    const b = await received(p);
    expect(b.audioBytes).toBeGreaterThan(a.audioBytes);
    expect(b.audioEnergy).toBeGreaterThan(0);
    expect(b.audioLevel).toBeGreaterThan(0);
  }

  // Cleo shares the screen; Ana and Ben decode its frames.
  await pc.getByRole('button', { name: 'Share screen' }).click();
  for (const p of [pa, pb]) {
    await expect.poll(async () => (await received(p)).framesDecoded, { timeout: 30_000 }).toBeGreaterThan(0);
    const a = await received(p);
    await sleep(3000);
    const b = await received(p);
    expect(b.framesDecoded).toBeGreaterThan(a.framesDecoded);
  }

  // Ana (creator, manager) removes Cleo: out of LiveKit, and the page of Cleo says so.
  await ana.api
    .delete(`/api/chat/rooms/${room.id}/participants/${cleo.id}`)
    .then((r) => expect(r.status()).toBe(200));
  await expect(pc.getByText('A manager removed you from the room.')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      async () => (await lk.listParticipants(`${await org(ana)}.${room.id}`)).map((p) => p.identity).sort(),
      { timeout: 30_000 },
    )
    .toEqual([ana.id, ben.id].sort());

  // A member who is not a manager cannot remove anyone.
  expect((await ben.api.delete(`/api/chat/rooms/${room.id}/participants/${ana.id}`)).status()).toBe(403);

  // Deleting the room disconnects whoever is still in it.
  await ana.api.delete(`/api/chat/rooms/${room.id}`).then((r) => expect(r.status()).toBe(200));
  await expect(pa.getByText('The room was deleted.')).toBeVisible({ timeout: 30_000 });
});

/** The organisation id: the prefix of the LiveKit room name (`<orgId>.<roomId>`). */
async function org(m: { api: import('@playwright/test').APIRequestContext }): Promise<string> {
  const me = await (await m.api.get('/api/chat/me')).json();
  return me.org.id as string;
}
