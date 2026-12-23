// The camera of a room, from the UI: off at the join, seen by the other when on, really stopped when off, and never left
// open by a permission answered after the person turned it off or left.
import { expect, test } from '@playwright/test';
import { HOLD_MIC, Person, roomView } from '../src/person.ts';
import { seedOrg } from '../src/plimail.ts';

/** Remembers every video track the page opened, to know which still film. */
const WATCH_CAMERA = () => {
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  const w = window as unknown as { __films: MediaStreamTrack[] };
  w.__films = [];
  md.getUserMedia = async (c) => {
    const stream = await orig(c);
    w.__films.push(...stream.getVideoTracks());
    return stream;
  };
};
const filming = (p: Person) =>
  p.page.evaluate(
    () =>
      (window as unknown as { __films: MediaStreamTrack[] }).__films.filter((t) => t.readyState === 'live')
        .length,
  );

test('camera: on, seen, off, and no late opening', async ({ browser }) => {
  const tag = `c${Date.now().toString(36)}`;
  const org = await seedOrg(tag, ['ana', 'ben']);
  const [a, b] = org.members;
  if (!a || !b) throw new Error('no users');
  const name = `room ${tag}`;
  const made = await a.api.post('/api/chat/rooms', { data: { name, access: 'org', memberIds: [] } });
  const roomId = ((await made.json()) as { room: { id: string } }).room.id;
  const ana = await Person.open(browser, a);
  const ben = await Person.open(browser, b);
  await ana.context.grantPermissions(['microphone', 'camera']);
  await ana.page.evaluate(WATCH_CAMERA);
  await ana.join(name);
  await ben.join(name);
  await expect(ana.btn('Turn camera on').first()).toBeEnabled();
  expect(await filming(ana)).toBe(0);
  const inList = async () => (await roomView(b.api, roomId)).find((p) => p.identity === a.id)?.camera;
  expect(await inList()).toBe(false);

  await ana.btn('Turn camera on').first().click();
  // The other decodes a picture that moves, in the tile.
  const seen = ben.page.getByLabel(/'s camera$/);
  await expect(seen).toBeVisible();
  const frames = () => seen.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames);
  await expect.poll(frames).toBeGreaterThan(5);
  expect(await seen.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  await expect.poll(inList).toBe(true);
  expect(await filming(ana)).toBe(1);
  await ana.shot('camera-own');
  await ben.shot('camera-seen');

  // With a shared screen the camera stays, small.
  await ben.btn('Share screen').first().click();
  await expect(ben.page.getByRole('region', { name: 'Shared screens' })).toBeVisible();
  await ben.page.waitForTimeout(1000);
  await expect(seen).toBeVisible();
  await ben.shot('camera-and-screen');
  await ben.btn('Stop sharing').first().click();

  // Off: gone for the other, and the capture is over.
  await ana.btn('Turn camera off').first().click();
  await expect(seen).toHaveCount(0);
  await expect.poll(() => filming(ana)).toBe(0);
  await expect.poll(inList).toBe(false);

  await ana.btn('Turn camera on').first().click();
  await expect(seen).toBeVisible();
  await expect.poll(() => filming(ana)).toBe(1);
  await ana.leave();
  await expect.poll(() => filming(ana)).toBe(0);
  await ana.join(name);
  await expect(ana.btn('Turn camera on').first()).toBeEnabled();
  expect(await filming(ana)).toBe(0);

  // The prompt answered after the person turned it off again, then after they left.
  await expect(ana.btn('Mute microphone').first()).toBeEnabled();
  await ana.page.waitForTimeout(1500);
  for (const change of ['off', 'leave'] as const) {
    await ana.page.evaluate(HOLD_MIC);
    await ana.btn('Turn camera on').first().click();
    if (change === 'off') await ana.btn('Turn camera off').first().click();
    else await ana.leave();
    await ana.page.evaluate(() => (window as unknown as { __gumRelease: () => void }).__gumRelease());
    await ana.page.waitForTimeout(3000);
    expect(await filming(ana), change).toBe(0);
  }
  await ana.close();
  await ben.close();
});
