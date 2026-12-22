// The short sounds of a room: someone comes in, someone leaves. Made with Web Audio, no file.
import type { Note } from '../sounds/sounds.ts';

let ctx: AudioContext | null = null;

function play(notes: readonly Note[]) {
  try {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime;
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.wave;
      osc.frequency.setValueAtTime(n.f, t0 + n.at);
      if (n.to) osc.frequency.exponentialRampToValueAtTime(n.to, t0 + n.at + n.dur);
      gain.gain.setValueAtTime(0.0001, t0 + n.at);
      gain.gain.exponentialRampToValueAtTime(n.vol * 0.5, t0 + n.at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + n.at);
      osc.stop(t0 + n.at + n.dur + 0.05);
    }
  } catch {
    // No audio output: the cue is a courtesy.
  }
}

const UP: readonly Note[] = [
  { f: 660, wave: 'sine', vol: 0.3, at: 0, dur: 0.09 },
  { f: 880, wave: 'sine', vol: 0.3, at: 0.08, dur: 0.12 },
];
const DOWN: readonly Note[] = [
  { f: 880, wave: 'sine', vol: 0.3, at: 0, dur: 0.09 },
  { f: 560, wave: 'sine', vol: 0.3, at: 0.08, dur: 0.14 },
];

export const cue = {
  join: () => play(UP),
  leave: () => play(DOWN),
};
