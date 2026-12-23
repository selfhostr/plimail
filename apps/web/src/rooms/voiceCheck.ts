// Is it a voice, or someone's breath? RNNoise takes some breaths for a voice (its probability goes over 0.9 on them), so
// the gate asks this before it opens. One sign is enough, over the last three frames of 10 ms:
// - RNNoise kept the sound: it takes 8 to 25 dB off a breath, next to nothing off a voice, whatever its probability says;
// - a pitch: vowels have one, moving air has none;
// - more above 4 kHz than under: "s", "ch" and whispers, where air blown on a microphone is low.
// Measured on recordings, see docs/voice-rooms.md. Pure, and nothing is allocated per frame.

const RATE = 48_000;
/** One frame in and out of RNNoise comes 10 ms later: the cleaned frame is compared with the one before. */
const FRAMES = 3;
const KEPT = 10 ** (-3 / 10);
const PITCH = 0.85;
const HISS = 10 ** (-3 / 10);

/** The pitch is looked for at 6 kHz, 70 to 400 Hz, over 25 ms. */
const DOWN = 8;
const WINDOW = 150;
const LAG_MIN = 14;
const LAG_MAX = 87;

/** A second-order Butterworth filter. */
class Filter {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private readonly b0: number;
  private readonly b1: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(kind: 'low' | 'high', hz: number) {
    const w = (2 * Math.PI * hz) / RATE;
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    const cos = Math.cos(w);
    this.b0 = (kind === 'low' ? 1 - cos : 1 + cos) / 2 / a0;
    this.b1 = (kind === 'low' ? 2 : -2) * this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  run(x: number): number {
    const y = this.b0 * (x + this.x2) + this.b1 * this.x1 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** The energy of the last frames. */
class Sum {
  private readonly last = new Float64Array(FRAMES);
  private at = 0;
  value = 0;

  push(energy: number) {
    this.last[this.at] = energy;
    this.at = (this.at + 1) % FRAMES;
    this.value = 0;
    for (const e of this.last) this.value += e;
  }
}

export class VoiceCheck {
  private readonly over110 = new Filter('high', 110);
  private readonly under900 = new Filter('low', 900);
  private readonly under900Again = new Filter('low', 900);
  private readonly over500 = new Filter('high', 500);
  private readonly under4k = new Filter('low', 4000);
  private readonly over4k = new Filter('high', 4000);
  private readonly raw = new Sum();
  private readonly clean = new Sum();
  private readonly speech = new Sum();
  private readonly hiss = new Sum();
  private readonly slow = new Float32Array(WINDOW + LAG_MAX + 1);
  private before = 0;

  /** The frame as the microphone gave it. */
  heard(frame: Float32Array): void {
    const n = frame.length / DOWN;
    this.slow.copyWithin(0, n);
    let raw = 0;
    let speech = 0;
    let hiss = 0;
    for (let i = 0; i < frame.length; i++) {
      const x = frame[i] as number;
      raw += x * x;
      const s = this.under4k.run(this.over500.run(x));
      speech += s * s;
      const h = this.over4k.run(x);
      hiss += h * h;
      const low = this.under900Again.run(this.under900.run(this.over110.run(x)));
      if (i % DOWN === DOWN - 1) this.slow[this.slow.length - n + (i - DOWN + 1) / DOWN] = low;
    }
    this.raw.push(this.before);
    this.before = raw;
    this.speech.push(speech);
    this.hiss.push(hiss);
  }

  /** The same frame, as RNNoise gives it back. */
  cleaned(frame: Float32Array): void {
    let e = 0;
    for (let i = 0; i < frame.length; i++) e += (frame[i] as number) ** 2;
    this.clean.push(e);
  }

  isVoice(): boolean {
    return (
      this.clean.value > this.raw.value * KEPT ||
      this.hiss.value > this.speech.value * HISS ||
      this.pitch() > PITCH
    );
  }

  /** The best likeness (0 to 1) of the sound with itself one period before. */
  private pitch(): number {
    const { slow } = this;
    const from = slow.length - WINDOW;
    let best = 0;
    let before = 0;
    let last = 0;
    for (let lag = LAG_MIN; lag <= LAG_MAX; lag++) {
      let xy = 0;
      let xx = 1e-9;
      let yy = 1e-9;
      for (let i = from; i < slow.length; i++) {
        const x = slow[i] as number;
        const y = slow[i - lag] as number;
        xy += x * y;
        xx += x * x;
        yy += y * y;
      }
      const now = xy / Math.sqrt(xx * yy);
      // A peak, not the slope that any low sound has at short periods.
      if (lag > LAG_MIN + 1 && last > best && last >= before && last >= now) best = last;
      before = last;
      last = now;
    }
    return best;
  }
}
