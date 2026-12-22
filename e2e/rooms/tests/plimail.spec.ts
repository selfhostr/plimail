import { expect, test } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { LK_HTTP_URL, LK_KEY, LK_SECRET } from '../src/env.ts';
import { delayUntil, Person, roomView } from '../src/person.ts';
import { sleep } from '../src/peers.ts';
import { type Member, seedOrg } from '../src/plimail.ts';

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
  const [pa, pb, pc] = await people(browser, [ana, ben, cleo]);
  const all = [pa, pb, pc] as Person[];
  const pd = await Person.open(browser, dan);
  try {
    log('opened');
    for (const p of all) await p.join(room.name).catch(async (e) => { await p.shot('join-failed'); throw e; });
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
    const before = await pa?.stats();
    await sleep(3000);
    expect((await pa?.stats())?.audioBytes ?? 0).toBeGreaterThan(before?.audioBytes ?? 0);
    await pd.leave();
    await expect
      .poll(async () => (await lk.listParticipants(room.lkName)).length, { timeout: 30_000 })
      .toBe(3);
    await expect(pa?.page.getByRole('list', { name: 'Participants' }).getByRole('listitem')).toHaveCount(3);
  } finally {
    await Promise.all([...all, pd].map((p) => p.shot('end')));
    await Promise.all([...all, pd].map((p) => p.close()));
  }
});
