import { describe, expect, it } from 'vitest';
import { SOUND_IDS, schedule, soundOf, volumeOf } from './sounds.ts';

function fakeContext() {
  const log: { f: number; gain: number; start: number }[] = [];
  return {
    log,
    ctx: {
      currentTime: 10,
      destination: {} as AudioDestinationNode,
      createOscillator: () => {
        const o = {
          type: 'sine',
          frequency: {
            setValueAtTime: (f: number) => {
              o.f = f;
            },
            exponentialRampToValueAtTime: () => {},
          },
          f: 0,
          connect: () => {},
          start: (t: number) => {
            o.t = t;
          },
          stop: () => {},
          t: 0,
        };
        return o as unknown as OscillatorNode;
      },
      createGain: () => {
        const g = {
          gain: {
            setValueAtTime: (v: number) => {
              log.push({ f: 0, gain: v, start: 0 });
            },
            exponentialRampToValueAtTime: () => {},
          },
          connect: () => {},
        };
        return g as unknown as GainNode;
      },
    },
  };
}

describe('notification sounds', () => {
  it('keeps the names the previous app wrote, and falls back to tritone', () => {
    expect(SOUND_IDS).toContain('tritone');
    expect(soundOf('marimba')).toBe('marimba');
    expect(soundOf('none')).toBe('none');
    expect(soundOf('custom')).toBe('tritone');
    expect(soundOf(undefined)).toBe('tritone');
  });

  it('reads the volume as 0 to 100', () => {
    expect(volumeOf('40')).toBe(40);
    expect(volumeOf(150)).toBe(100);
    expect(volumeOf(undefined)).toBe(70);
    expect(volumeOf('abc')).toBe(70);
    expect(volumeOf(0)).toBe(0);
  });

  it('schedules every note, scaled by the volume, and nothing at volume 0', () => {
    const loud = fakeContext();
    expect(schedule(loud.ctx, 'tritone', 100)).toBe(3);
    const soft = fakeContext();
    schedule(soft.ctx, 'tritone', 50);
    expect(soft.log[0]?.gain).toBeCloseTo((loud.log[0]?.gain ?? 0) / 2);
    const mute = fakeContext();
    expect(schedule(mute.ctx, 'tritone', 0)).toBe(0);
    expect(mute.log).toHaveLength(0);
  });
});
