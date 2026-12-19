// Voice notes (specs/api/chat-voice.md) in a real Chromium with a fake microphone that plays a WAV file
// (--use-fake-device-for-media-stream, --use-file-for-fake-audio-capture), against the mock server
// (src/mocks/chat.ts): record, listen, send, the transcription arriving under the bubble, the folded text, the
// summary, the keyboard, and a refused microphone. `VOICE_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-17T10:00:00+01:00');
const GENERAL = '00000000-0000-4000-8000-000000007102';
const shots = process.env.VOICE_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'voice');

/** Twelve seconds of a tone that swells and fades like speech, 16 kHz mono 16-bit: what the fake microphone plays. */
function speech(): string {
  const rate = 16_000;
  const n = rate * 12;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const swell = Math.abs(Math.sin(t * 2.3)) * (0.3 + 0.7 * Math.abs(Math.sin(t * 0.7)));
    data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 180 * t) * swell * 14_000), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  const file = join(mkdtempSync(join(tmpdir(), 'voice-')), 'speech.wav');
  writeFileSync(file, Buffer.concat([head, data]));
  return file;
}

test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${speech()}`,
    ],
  },
});

async function start(page: Page, light: boolean, extra: Record<string, string> = {}) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ light, extra }) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    },
    { light, extra },
  );
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`records, listens, sends, reads the transcription and the summary (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto(`/chat?c=${GENERAL}`);
    const centre = page.getByRole('region', { name: '#général' });
    await expect(centre).toBeVisible();

    await page.getByRole('button', { name: 'Enregistrer une note vocale' }).click();
    const stop = page.getByRole('button', { name: 'Arrêter l’enregistrement' });
    await expect(stop).toBeFocused();
    await page.waitForTimeout(9500);
    await expect(page.getByRole('timer')).toHaveText(/^0:09$|^0:1\d$/);
    await shot(page, `voice-recording-${theme}`);
    await stop.click();

    const review = page.getByRole('group', { name: 'Écouter avant d’envoyer' });
    await expect(review.locator('audio')).toBeVisible();
    await shot(page, `voice-review-${theme}`);
    await review.getByRole('button', { name: 'Envoyer la note vocale' }).click();

    // The note is in the thread at once, its transcription pending, then the text arrives by the event.
    const bubble = centre.getByRole('group', { name: /^Note vocale de .*, 0:(09|1\d)$/ }).last();
    await expect(bubble).toBeVisible();
    const note = bubble.locator('xpath=..');
    await expect(note.getByRole('status')).toHaveText('Transcription…');
    await shot(page, `voice-pending-${theme}`);
    const text = note.getByText(/Bonjour à tous, je voulais faire un point rapide/);
    await expect(text).toBeVisible({ timeout: 8000 });
    // Folded after three lines, with its link; the summary button appears for a long note.
    await expect(note.getByRole('button', { name: 'Afficher tout' })).toBeVisible();
    await expect(note.getByRole('button', { name: 'Résumer' })).toBeVisible();
    await shot(page, `voice-transcript-${theme}`);
    await note.getByRole('button', { name: 'Afficher tout' }).click();
    await expect(note.getByRole('button', { name: 'Réduire' })).toBeVisible();
    await note.getByRole('button', { name: 'Résumer' }).click();
    const summary = note.getByRole('region', { name: 'Résumé' });
    await expect(summary).toContainText('Livraison jeudi matin');
    await expect(note.getByRole('button', { name: 'Résumer' })).toHaveCount(0);
    await shot(page, `voice-summary-${theme}`);

    // Playback, from the keyboard: play, speed, and a seek on the waveform.
    await note.getByRole('button', { name: 'Vitesse de lecture : 1×' }).click();
    await expect(note.getByRole('button', { name: 'Vitesse de lecture : 1,5×' })).toBeVisible();
    await note.getByRole('button', { name: 'Lire' }).click();
    await expect(note.getByRole('button', { name: 'Pause' })).toBeVisible();
    await note.getByRole('button', { name: 'Pause' }).click();
    const slider = note.getByRole('slider', { name: 'Position dans la note vocale' });
    await slider.focus();
    await slider.press('ArrowRight');
    await expect(slider).not.toHaveAttribute('aria-valuenow', '0');
    await shot(page, `voice-player-${theme}`);
  });
}

test('a short note shows its transcription whole and no Summarize button', async ({ page }) => {
  await start(page, false);
  await page.goto(`/chat?c=${GENERAL}`);
  await page.getByRole('button', { name: 'Enregistrer une note vocale' }).click();
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: 'Arrêter l’enregistrement' }).click();
  await page.getByRole('button', { name: 'Envoyer la note vocale' }).click();
  const note = page
    .getByRole('region', { name: '#général' })
    .getByRole('group', { name: /^Note vocale de/ })
    .last()
    .locator('xpath=..');
  await expect(note.getByText('Salut, je suis en route, j’arrive dans dix minutes.')).toBeVisible({
    timeout: 8000,
  });
  await expect(note.getByRole('button', { name: 'Résumer' })).toHaveCount(0);
  await expect(note.getByRole('button', { name: 'Afficher tout' })).toHaveCount(0);
});

test('without a transcription service the note is sent with a discreet mention', async ({ page }) => {
  await start(page, false, { 'plimail.mock.sttOff': '1' });
  await page.goto(`/chat?c=${GENERAL}`);
  await page.getByRole('button', { name: 'Enregistrer une note vocale' }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Arrêter l’enregistrement' }).click();
  await page.getByRole('button', { name: 'Envoyer la note vocale' }).click();
  const note = page
    .getByRole('region', { name: '#général' })
    .getByRole('group', { name: /^Note vocale de/ })
    .last()
    .locator('xpath=..');
  await expect(note.getByText('Pas de transcription')).toBeVisible();
  await expect(note.getByRole('button', { name: 'Lire' })).toBeVisible();
});

test('a refused microphone says what to do', async ({ page }) => {
  await start(page, false);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await page.goto(`/chat?c=${GENERAL}`);
  await page.getByRole('button', { name: 'Enregistrer une note vocale' }).click();
  await expect(page.getByRole('alert')).toContainText('Le micro est bloqué');
  await shot(page, 'voice-denied-dark');
  await page.getByRole('button', { name: 'Fermer' }).click();
  await expect(page.getByRole('button', { name: 'Enregistrer une note vocale' })).toBeVisible();
});
