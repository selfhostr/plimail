// Lets a microphone through only while someone speaks. Works on the 10 ms frames that RNNoise cleaned and on the
// probability of a voice that it gives with each. Pure, so that it is tested without audio.

export const FRAME = 480;
/** A voice for sure: this probability, this many frames in a row. A key or a click does not last that long. */
const VOICE = 0.9;
const START_FRAMES = 3;
/** Kept open after the last sure frame: the ends of words and the short pauses. */
const HOLD_FRAMES = 30;
/** The sound waits this long, so that the gate is open when the first syllable comes. */
export const LOOKAHEAD_FRAMES = 4;
/** Gain steps per sample: open in about 3 ms, close in about 20 ms, without a click. */
const OPEN = 1 / 144;
const CLOSE = 1 / 960;

export class VoiceGate {
  private readonly waiting: Float32Array[] = [];
  private sure = 0;
  private hold = 0;
  private gain = 0;
  /** Frames left in which the last sign of a voice counts. */
  private sign = 0;

  /** The voice goes out. */
  get open(): boolean {
    return this.hold > 0;
  }

  /**
   * Takes a clean frame, gives the one of `LOOKAHEAD_FRAMES` before (null at the start). `isVoice` tells a voice from a
   * breath (voiceCheck.ts); asked only to open: once open, no sound inside a word is judged again.
   */
  push(frame: Float32Array, voice: number, isVoice: () => boolean = () => true): Float32Array | null {
    this.sure = voice >= VOICE ? this.sure + 1 : 0;
    if (this.sure > 0 && !this.open && isVoice()) this.sign = START_FRAMES;
    else if (this.sign > 0) this.sign--;
    if (this.sure >= START_FRAMES && (this.open || this.sign > 0)) this.hold = HOLD_FRAMES + LOOKAHEAD_FRAMES;
    else if (this.hold > 0) this.hold--;
    this.waiting.push(frame);
    if (this.waiting.length <= LOOKAHEAD_FRAMES) return null;
    const out = this.waiting.shift() as Float32Array;
    const open = this.hold > 0;
    for (let i = 0; i < out.length; i++) {
      this.gain = open ? Math.min(1, this.gain + OPEN) : Math.max(0, this.gain - CLOSE);
      out[i] = (out[i] as number) * this.gain;
    }
    return out;
  }
}

/** Web Audio gives 128 samples at a time, RNNoise takes 480: collects one, serves the other, one frame behind. */
export class Frames {
  private readonly input = new Float32Array(FRAME);
  private filled = 0;
  private readonly ready: Float32Array[] = [new Float32Array(FRAME)];
  private read = 0;
  private readonly work: (frame: Float32Array) => Float32Array | null;

  constructor(work: (frame: Float32Array) => Float32Array | null) {
    this.work = work;
  }

  /** `input` null: silence (nothing is connected). */
  process(input: Float32Array | null, output: Float32Array): void {
    for (let i = 0; i < output.length; i++) {
      this.input[this.filled++] = input?.[i] ?? 0;
      if (this.filled === FRAME) {
        this.filled = 0;
        this.ready.push(this.work(this.input.slice()) ?? new Float32Array(FRAME));
      }
      const frame = this.ready[0];
      output[i] = frame?.[this.read] ?? 0;
      if (frame && ++this.read === FRAME) {
        this.read = 0;
        this.ready.shift();
      }
    }
  }
}
