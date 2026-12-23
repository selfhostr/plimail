// The noise reduction of the microphone, for real: a browser whose microphone plays a recording, another that listens.
// ROOMS_NOISE_WAV: the absolute path of the recording (PCM WAV), for example a keyboard of MS-SNSD
// (https://github.com/microsoft/MS-SNSD, noise_test/Typing_2.wav). Real keys only: noise bursts made by a script do not
// sound like keys to the network, and go through. A breath or blowing works the same way. ROOMS_VOICE=1 says that it is a
// voice, which must go through.
import { expect, test } from '@playwright/test';
import { Person } from '../src/person.ts';
import { seedOrg } from '../src/plimail.ts';

test('others hear the voice, not the keyboard; the switch works during the call', async ({ playwright }) => {
  const wav = process.env.ROOMS_NOISE_WAV;
  test.skip(!wav, 'set ROOMS_NOISE_WAV to a recording');
  const browser = await playwright.chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const tag = `n${Date.now().toString(36)}`;
  const org = await seedOrg(tag, ['ana', 'ben']);
  const [a, b] = org.members;
  if (!a || !b) throw new Error('no users');
  const name = `room ${tag}`;
  await a.api.post('/api/chat/rooms', { data: { name, access: 'org', memberIds: [] } });
  const errors: string[] = [];
  const ana = await Person.open(browser, a, false, true);
  ana.page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const ben = await Person.open(browser, b, false, true);
  await ana.join(name);
  await ben.join(name);
  await ben.btn('Mute microphone').first().click();

  /** Mean level that ben receives over 12 s (two rounds of the recording), in dB. */
  const level = async () => {
    await ben.page.waitForTimeout(1500);
    const from = (await ben.stats()).audioEnergy;
    await ben.page.waitForTimeout(12_000);
    return 10 * Math.log10(((await ben.stats()).audioEnergy - from) / 12 + 1e-10);
  };
  const flip = async () => {
    await ana.btn('Microphone and speakers').click();
    const box = ana.page.getByRole('checkbox', { name: 'Noise reduction' });
    const was = await box.isChecked();
    await box.click();
    expect(await box.isChecked()).toBe(!was);
    await ana.shot(`devices-${was ? 'off' : 'on'}`);
    await ana.page.keyboard.press('Escape');
  };

  const on = await level();
  await flip();
  const off = await level();
  await flip();
  const again = await level();
  const line = `on ${on.toFixed(1)} dB, off ${off.toFixed(1)} dB, on again ${again.toFixed(1)} dB`;
  console.log(line);
  test.info().annotations.push({ type: 'measure', description: line });
  if (process.env.ROOMS_VOICE) {
    expect(Math.abs(on - off)).toBeLessThan(4);
    expect(Math.abs(again - off)).toBeLessThan(4);
  } else {
    expect(off - on).toBeGreaterThan(20);
    expect(off - again).toBeGreaterThan(20);
  }
  // Muted then open again: still filtered, and still there.
  await ana.btn('Mute microphone').first().click();
  await ana.btn('Unmute microphone').first().click();
  const reopened = await level();
  console.log(`opened again ${reopened.toFixed(1)} dB`);
  if (process.env.ROOMS_VOICE) expect(Math.abs(reopened - off)).toBeLessThan(4);
  else expect(off - reopened).toBeGreaterThan(20);
  await expect(ana.page.getByText('Noise reduction does not work here')).toHaveCount(0);
  expect(errors.filter((e) => /Content Security Policy|wasm/i.test(e))).toEqual([]);
  await browser.close();
});
