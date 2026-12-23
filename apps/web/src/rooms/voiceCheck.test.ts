import { describe, expect, it } from 'vitest';
import { VoiceCheck } from './voiceCheck.ts';
import { FRAME, VoiceGate } from './voiceGate.ts';

const RATE = 48_000;
let seed = 1;
const noise = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 1_073_741_824 - 1;
};
/** White noise through one-pole filters: under `low` Hz twice, over `high` Hz once. */
function air(low: number, high = 0): () => number {
  const a = 1 - Math.exp((-2 * Math.PI * low) / RATE);
  const b = 1 - Math.exp((-2 * Math.PI * high) / RATE);
  let x1 = 0;
  let x2 = 0;
  let slow = 0;
  return () => {
    x1 += a * (noise() - x1);
    x2 += a * (x1 - x2);
    slow += b * (x2 - slow);
    return high ? x2 - slow : x2;
  };
}
/** A vowel: the harmonics of a voice of `hz`, stronger around 600 Hz. */
function vowel(hz: number): () => number {
  let t = 0;
  return () => {
    let y = 0;
    for (let k = 1; k * hz < 3000; k++)
      y += Math.sin((2 * Math.PI * k * hz * t) / RATE) / (1 + ((k * hz - 600) / 400) ** 2);
    t++;
    return y;
  };
}

/**
 * Whether the check says voice, for each frame of a sound of this level (dBFS), when RNNoise takes `cut` dB off it. It
 * gives every sound back one frame later.
 */
function answers(sound: () => number, cut: number, db = -30, frames = 40): boolean[] {
  const all = Float32Array.from({ length: FRAME * frames }, sound);
  const rms = Math.sqrt(all.reduce((s, x) => s + x * x, 0) / all.length);
  const x = all.map((v) => (v / rms) * 10 ** (db / 20));
  const check = new VoiceCheck();
  let before = new Float32Array(FRAME);
  return Array.from({ length: frames }, (_, i) => {
    const frame = x.slice(i * FRAME, (i + 1) * FRAME);
    check.heard(frame);
    check.cleaned(before.map((v) => v * 10 ** (-cut / 20)));
    before = frame;
    return check.isVoice();
  }).slice(5);
}
const share = (a: boolean[]) => a.filter(Boolean).length / a.length;

describe('a voice or a breath', () => {
  it('knows blowing and breathing, at any level, once RNNoise took most of it off', () => {
    for (const db of [-8, -30, -55]) {
      expect(share(answers(air(300), 12, db))).toBe(0);
      expect(share(answers(air(2500, 400), 12, db))).toBe(0);
    }
  });

  it('knows a voice by its pitch, low, high or quiet, even when RNNoise took much of it off', () => {
    for (const hz of [85, 120, 220, 330])
      for (const db of [-20, -55]) expect(share(answers(vowel(hz), 12, db))).toBeGreaterThan(0.9);
  });

  it('knows "s" and a whisper by what is over 4 kHz', () => {
    expect(share(answers(air(20_000, 5000), 12))).toBe(1);
  });

  it('believes RNNoise when it leaves the sound as it is: "f", "p", the start of a word', () => {
    expect(share(answers(air(2500, 400), 1))).toBe(1);
  });
});

describe('the gate with that check', () => {
  const run = (sounds: { sound: () => number; frames: number; cut: number; voice: number }[]) => {
    const gate = new VoiceGate();
    const check = new VoiceCheck();
    let asked = 0;
    const opened: boolean[] = [];
    let before = new Float32Array(FRAME);
    for (const { sound, frames, cut, voice } of sounds)
      for (let i = 0; i < frames; i++) {
        const frame = Float32Array.from({ length: FRAME }, sound);
        check.heard(frame);
        const clean = before.map((v) => v * 10 ** (-cut / 20));
        check.cleaned(clean);
        before = frame;
        gate.push(clean, voice, () => {
          asked++;
          return check.isVoice();
        });
        opened.push(gate.open);
      }
    return { opened, asked: () => asked };
  };
  const quiet = { sound: () => 0, frames: 20, cut: 0, voice: 0 };

  it('stays closed for a breath that RNNoise is sure is a voice', () => {
    const { opened } = run([quiet, { sound: air(2500, 400), frames: 60, cut: 12, voice: 1 }]);
    expect(opened).not.toContain(true);
  });

  it('opens as soon as before for a voice', () => {
    const { opened } = run([quiet, { sound: vowel(120), frames: 20, cut: 0, voice: 1 }]);
    expect(opened.indexOf(true)).toBe(22);
  });

  it('opens for a word that comes after a breath, on its first frames', () => {
    const { opened } = run([
      quiet,
      { sound: air(2500, 400), frames: 60, cut: 12, voice: 1 },
      { sound: vowel(200), frames: 20, cut: 0, voice: 1 },
    ]);
    // Within the 40 ms that the sound waits.
    expect(opened.indexOf(true)).toBeGreaterThanOrEqual(80);
    expect(opened.indexOf(true)).toBeLessThanOrEqual(84);
  });

  it('judges nothing once open: an "f" inside a word is kept, whatever RNNoise takes off it', () => {
    const { opened, asked } = run([
      quiet,
      { sound: vowel(120), frames: 10, cut: 0, voice: 1 },
      { sound: air(2500, 400), frames: 20, cut: 12, voice: 0.95 },
      { sound: vowel(120), frames: 10, cut: 0, voice: 1 },
    ]);
    expect(opened.slice(22)).not.toContain(false);
    expect(asked()).toBeLessThanOrEqual(3);
  });
});
