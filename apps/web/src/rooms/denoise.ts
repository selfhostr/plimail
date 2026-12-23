// The noise reduction of the microphone: RNNoise (a small neural network, WebAssembly) in an AudioWorklet, between the
// microphone and LiveKit. The browser's own `noiseSuppression` only takes steady noise (a fan, hiss); this one takes
// keys and clicks too. All of it runs in this browser, on the speaker's side. Loaded with the first opened microphone.
import { loadRnnoise, RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWasm from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasm from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import rnnoiseWorklet from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url&no-inline';
import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';

/** RNNoise only knows 48 kHz; the browser resamples a microphone that gives another rate. */
const RATE = 48_000;
const START_MS = 2000;

export type Denoiser = {
  /** One processor for one microphone track. `onBroken` when it stops working after it started. */
  processor(onBroken: () => void): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>;
  context: AudioContext;
  close(): void;
};

/** A context that does not run gives silence, not an error: the caller must not put it in the way of a voice. */
async function running(context: AudioContext) {
  if (context.state === 'running') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, START_MS);
  });
  await Promise.race([context.resume(), late]);
  clearTimeout(timer);
  if ((context.state as AudioContextState) !== 'running') throw new Error('the audio context does not start');
}

/** Rejects when this browser cannot run it. */
export async function createDenoiser(): Promise<Denoiser> {
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  try {
    const [wasmBinary] = await Promise.all([
      loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm }),
      context.audioWorklet.addModule(rnnoiseWorklet),
    ]);
    // The worklet compiles on its own and says nothing when it fails (a CSP without 'wasm-unsafe-eval', a broken
    // file): it would send silence. The same compilation here fails out loud.
    await WebAssembly.compile(wasmBinary);
    return {
      context,
      close: () => void context.close().catch(() => {}),
      processor: (onBroken) => createProcessor(context, wasmBinary, onBroken),
    };
  } catch (err) {
    void context.close().catch(() => {});
    throw err;
  }
}

function createProcessor(
  context: AudioContext,
  wasmBinary: ArrayBuffer,
  onBroken: () => void,
): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let source: MediaStreamAudioSourceNode | null = null;
  let node: RnnoiseWorkletNode | null = null;
  let out: MediaStreamAudioDestinationNode | null = null;
  const onState = () => {
    // An interruption (a phone call, a locked screen) suspends the context: asked to run again.
    if (context.state !== 'running' && context.state !== 'closed') running(context).catch(onBroken);
  };
  const destroy = async () => {
    context.removeEventListener('statechange', onState);
    source?.disconnect();
    if (node) {
      node.onprocessorerror = null;
      node.disconnect();
      node.destroy();
    }
    for (const t of out?.stream.getTracks() ?? []) t.stop();
    source = node = out = null;
    self.processedTrack = undefined;
  };
  const init = async ({ track }: { track: MediaStreamTrack }) => {
    await running(context);
    source = context.createMediaStreamSource(new MediaStream([track]));
    node = new RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary });
    node.channelCount = 1;
    node.channelCountMode = 'explicit';
    node.onprocessorerror = onBroken;
    out = context.createMediaStreamDestination();
    out.channelCount = 1;
    source.connect(node).connect(out);
    context.addEventListener('statechange', onState);
    self.processedTrack = out.stream.getAudioTracks()[0];
  };
  const self: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: 'plimail-rnnoise',
    init,
    async restart(opts) {
      await destroy();
      await init(opts);
    },
    destroy,
  };
  return self;
}
