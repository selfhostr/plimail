import { defineConfig, devices } from '@playwright/test';

// Chromium with fake camera/microphone devices (a beeping tone) and a screen picked without a prompt. Needs a
// LiveKit (lab/livekit/compose.yml) for `lk` and `lk-udp-blocked`, a running Plimail for `plimail`. Run by hand,
// never by CI: see README.md.
const use = {
  ...devices['Desktop Chrome'],
  locale: 'en-US',
  permissions: ['microphone' as const],
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // A recorded voice (PCM WAV) as the microphone of everyone: the scenarios then run with the noise reduction on.
      ...(process.env.ROOMS_VOICE_WAV
        ? [`--use-file-for-fake-audio-capture=${process.env.ROOMS_VOICE_WAV}`]
        : []),
      '--auto-select-desktop-capture-source=Entire screen',
      '--auto-accept-this-tab-capture',
      '--autoplay-policy=no-user-gesture-required',
      // A page served over http on a container name is not a secure context: getUserMedia needs one.
      `--unsafely-treat-insecure-origin-as-secure=${process.env.ROOMS_INSECURE_ORIGINS ?? 'http://localhost'}`,
    ],
  },
};

export default defineConfig({
  testDir: 'tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  use: { actionTimeout: 15_000 },
  expect: { timeout: 30_000 },
  reporter: [['list'], ['json', { outputFile: 'test-results/report.json' }]],
  outputDir: 'test-results',
  projects: [
    { name: 'lk', testMatch: 'lk.spec.ts', use },
    { name: 'lk-udp-blocked', testMatch: 'udp-blocked.spec.ts', use },
    {
      name: 'plimail',
      testMatch: /(plimail|noise|ring|camera|dbg)\.spec\.ts/,
      use: { ...use, actionTimeout: 15_000, viewport: { width: 1400, height: 900 } },
    },
    // The long call (ROOMS_LONG minutes, default 16): run-long.sh up first, see README.md. Not part of a plain run.
    {
      name: 'long',
      testMatch: 'longcall.spec.ts',
      timeout: 60 * 60_000,
      use: { ...use, actionTimeout: 15_000, viewport: { width: 1400, height: 900 } },
    },
  ],
});
