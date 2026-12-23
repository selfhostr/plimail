// The ring of who speaks against the sound itself: ana's microphone plays a recording, ben's page is read. The sound is
// measured there on the very track that the page plays, every 128 samples; the ring at each change of the page.
// ROOMS_RING_WAV: the absolute path of a recording with a voice and silences of a second or more (PCM WAV). The delays
// are printed; ROOMS_RING_MEASURE=1 only measures, for a build that is known to be wrong.
import { expect, test } from '@playwright/test';
import { Person } from '../src/person.ts';
import { seedOrg } from '../src/plimail.ts';

type Edge = { at: number; on: boolean };
const SECONDS = 45;
/** A pause between words is not the end of the speech. */
const PAUSE_MS = 600;

/** Runs in the page: records the ring of the room, of the list at the left, and with `sound` the level that is played. */
const RECORD = (sound: boolean) => {
  const w = window as unknown as { __ring: Edge[]; __list: Edge[]; __loud: number[] };
  w.__ring = [];
  w.__list = [];
  w.__loud = [];
  const now = () => performance.timeOrigin + performance.now();
  const watch = (to: Edge[], on: () => boolean) => {
    let was = false;
    const look = () => {
      if (on() === was) return;
      was = !was;
      to.push({ at: now(), on: was });
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
  };
  const inTile = () => document.querySelector('li[data-speaking]') !== null;
  watch(w.__ring, inTile);
  watch(w.__list, () =>
    [...document.querySelectorAll('.sr-only')].some(
      (x) => x.textContent === 'Speaking' && !x.closest('[data-speaking]'),
    ),
  );
  if (!sound) return;
  const el = [...document.querySelectorAll('audio')].find((a) => a.srcObject);
  const code = `registerProcessor('loud', class extends AudioWorkletProcessor {
    process(i) { let s = 0; for (const x of i[0][0] ?? []) s += x * x; if (s / 128 > 1e-5) this.port.postMessage(0); return true; }
  })`;
  const context = new AudioContext();
  void context.audioWorklet.addModule(`data:text/javascript,${encodeURIComponent(code)}`).then(() => {
    const node = new AudioWorkletNode(context, 'loud');
    node.port.onmessage = () => w.__loud.push(now());
    context.createMediaStreamSource(el?.srcObject as MediaStream).connect(node);
  });
};

/** The stretches of sound, words joined over their pauses. */
function stretches(loud: number[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const at of loud) {
    const last = out.at(-1);
    if (last && at - last.to < PAUSE_MS) last.to = at;
    else out.push({ from: at, to: at });
  }
  return out.filter((s) => s.to - s.from > 200);
}
const median = (x: number[]) => [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)] ?? Number.NaN;
const say = (x: number[]) =>
  `median ${median(x).toFixed(0)} ms, from ${Math.min(...x).toFixed(0)} to ${Math.max(...x).toFixed(0)}`;

test('the ring follows the sound, in the room and in the list, and never lights in silence', async ({
  playwright,
}) => {
  const wav = process.env.ROOMS_RING_WAV;
  test.skip(!wav, 'set ROOMS_RING_WAV to a recording');
  const browser = await playwright.chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const tag = `g${Date.now().toString(36)}`;
  const org = await seedOrg(tag, ['ana', 'ben']);
  const [a, b] = org.members;
  if (!a || !b) throw new Error('no users');
  const name = `room ${tag}`;
  await a.api.post('/api/chat/rooms', { data: { name, access: 'org', memberIds: [] } });
  const ana = await Person.open(browser, a, false, true);
  const ben = await Person.open(browser, b, false, true);
  await ana.join(name);
  await ben.join(name);
  await ben.btn('Mute microphone').first().click();
  await ben.page.waitForTimeout(6000);
  await ben.page.evaluate(RECORD, true);
  await ana.page.evaluate(RECORD, false);
  await ben.page.waitForTimeout(SECONDS * 1000);
  const read = (p: Person) =>
    p.page.evaluate(() => {
      const w = window as unknown as { __ring: Edge[]; __list: Edge[]; __loud: number[] };
      return { ring: w.__ring, list: w.__list, loud: w.__loud };
    });
  const atBen = await read(ben);
  const atAna = await read(ana);
  const heard = stretches(atBen.loud).slice(1, -1);
  expect(heard.length).toBeGreaterThan(3);

  const against = (edges: Edge[]) => {
    const on: number[] = [];
    const off: number[] = [];
    let missed = 0;
    let flicker = 0;
    for (const s of heard) {
      const start = edges.find((e) => e.on && e.at > s.from - 400 && e.at < s.to);
      if (!start) {
        missed++;
        continue;
      }
      on.push(start.at - s.from);
      const inside = edges.filter((e) => !e.on && e.at > start.at && e.at < s.to);
      flicker += inside.length;
      const end = edges.find((e) => !e.on && e.at >= s.to);
      if (end) off.push(end.at - s.to);
    }
    // Lit with no sound from a little before to the end.
    const flashes = edges.filter(
      (e) => e.on && !atBen.loud.some((at) => at > e.at - 400 && at < e.at + 400),
    ).length;
    return { on, off, missed, flicker, flashes };
  };
  const ring = against(atBen.ring);
  const list = against(atBen.list);
  const own = against(atAna.ring);
  for (const [who, r] of Object.entries({ ring, list, own }))
    console.log(
      `${who}: ${heard.length} stretches; on ${say(r.on)}; off ${say(r.off)}; missed ${r.missed}, off inside a stretch ${r.flicker}, flashes in silence ${r.flashes}`,
    );
  if (!process.env.ROOMS_RING_MEASURE) {
    for (const r of [ring, list]) {
      expect(r.missed).toBe(0);
      expect(r.flashes).toBe(0);
      expect(median(r.on)).toBeLessThan(130);
      expect(median(r.off)).toBeGreaterThan(150);
      expect(median(r.off)).toBeLessThan(400);
    }
    expect(own.missed).toBe(0);
    expect(own.flashes).toBe(0);
  }
  // Muted: no ring at all, on either side, though the recording goes on.
  await ana.btn('Mute microphone').first().click();
  await ben.page.waitForTimeout(1000);
  for (const p of [ana, ben]) await expect(p.page.locator('[data-speaking]')).toHaveCount(0);
  await browser.close();
});
