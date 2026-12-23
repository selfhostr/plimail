import { describe, expect, it } from 'vitest';
import { FRAME, Frames, LOOKAHEAD_FRAMES, VoiceGate } from './voiceGate.ts';

const level = (f: Float32Array | null) => Math.max(0, ...(f ?? []).map(Math.abs));
/** The level of each frame that comes out, for these probabilities of a voice. */
function run(voices: number[]): number[] {
  const gate = new VoiceGate();
  return voices.map((v) => level(gate.push(new Float32Array(FRAME).fill(0.5), v)));
}
const times = (n: number, v: number) => Array<number>(n).fill(v);

describe('the voice gate', () => {
  it('lets nothing through while nobody speaks, keys that look like a voice for an instant included', () => {
    expect(Math.max(...run([...times(50, 0.3), 1, 1, ...times(50, 0.6), 1, ...times(50, 0)]))).toBe(0);
  });

  it('is open before the first sure frame of a voice comes out', () => {
    const out = run([...times(20, 0), ...times(20, 1)]);
    // Frame 20 is the first of the voice; it comes out LOOKAHEAD_FRAMES later, whole.
    expect(out[20 + LOOKAHEAD_FRAMES]).toBeCloseTo(0.5);
    expect(out[18]).toBe(0);
  });

  it('stays open through a pause of a quarter of a second, and closes after a long one', () => {
    const pause = run([...times(20, 1), ...times(25, 0), ...times(20, 1)]);
    expect(Math.min(...pause.slice(10))).toBeCloseTo(0.5);
    expect(run([...times(20, 1), ...times(60, 0)]).at(-1)).toBe(0);
  });

  it('never jumps: the gain moves in small steps', () => {
    const gate = new VoiceGate();
    let last = 0;
    let jump = 0;
    for (const v of [...times(20, 1), ...times(60, 0), ...times(20, 1)])
      for (const x of gate.push(new Float32Array(FRAME).fill(1), v) ?? []) {
        jump = Math.max(jump, Math.abs(x - last));
        last = x;
      }
    expect(jump).toBeLessThan(0.01);
  });
});

describe('the frames', () => {
  it('give back every sample in order, one frame later, from blocks of 128', () => {
    const f = new Frames((x) => x);
    const got: number[] = [];
    for (let at = 0; at < 128 * 60; at += 128) {
      const out = new Float32Array(128);
      f.process(
        Float32Array.from({ length: 128 }, (_, i) => at + i + 1),
        out,
      );
      got.push(...out);
    }
    expect(got.slice(0, FRAME).every((x) => x === 0)).toBe(true);
    expect(got.slice(FRAME).every((x, i) => x === i + 1)).toBe(true);
  });
});
