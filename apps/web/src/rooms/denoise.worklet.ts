// Runs in the audio thread: RNNoise, then the voice gate. Built as its own file with the network inside (about 3 MB
// compressed), loaded when someone joins a room and kept by the service worker's cache like any built file.
import { Rnnoise } from '@shiguredo/rnnoise-wasm';
import { VoiceCheck } from './voiceCheck.ts';
import { Frames, VoiceGate } from './voiceGate.ts';

// The audio thread's globals, which the DOM library does not type.
declare const registerProcessor: (name: string, processor: unknown) => void;
declare const AudioWorkletProcessor: { new (): { readonly port: MessagePort } };

// The library looks for a page or a worker and refuses the audio thread, where it runs as well.
(globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope ??= class {};

let engine: Promise<Rnnoise> | undefined;
/** RNNoise takes samples on the scale of 16-bit integers. */
const SCALE = 32_767;

class Denoise extends AudioWorkletProcessor {
  private frames: Frames | null = null;
  private stop = () => {
    this.stopped = true;
  };
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = () => this.stop();
    engine ??= Rnnoise.load();
    engine.then(
      (rnnoise) => {
        if (this.stopped) return;
        const state = rnnoise.createDenoiseState();
        const gate = new VoiceGate();
        const check = new VoiceCheck();
        const isVoice = () => check.isVoice();
        let open = false;
        this.stop = () => {
          if (!this.stopped) state.destroy();
          this.stopped = true;
        };
        this.frames = new Frames((frame) => {
          check.heard(frame);
          for (let i = 0; i < frame.length; i++) frame[i] = (frame[i] as number) * SCALE;
          const voice = state.processFrame(frame);
          for (let i = 0; i < frame.length; i++) frame[i] = (frame[i] as number) / SCALE;
          check.cleaned(frame);
          const out = gate.push(frame, voice, isVoice);
          // The page shows who speaks: told when it changes, never per frame.
          if (gate.open !== open) {
            open = gate.open;
            this.port.postMessage(open ? 'open' : 'closed');
          }
          return out;
        });
        this.port.postMessage('ready');
      },
      () => this.port.postMessage('failed'),
    );
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const out = outputs[0]?.[0];
    if (out) this.frames?.process(inputs[0]?.[0] ?? null, out);
    return true;
  }
}

registerProcessor('plimail-denoise', Denoise);
