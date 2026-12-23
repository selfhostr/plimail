// The noise reduction of the microphone: RNNoise (a small neural network, WebAssembly) and a voice gate in an
// AudioWorklet (denoise.worklet.ts), between the microphone and LiveKit. The browser's own `noiseSuppression` only takes
// steady noise (a fan, hiss); this one takes keys, clicks and rustling too, and sends nothing while nobody speaks. All
// of it runs in this browser, on the speaker's side.
import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';
import workletUrl from './denoise.worklet.ts?worker&url';

/** RNNoise only knows 48 kHz; the browser resamples a microphone that gives another rate. */
const RATE = 48_000;
const START_MS = 3000;

type OnGate = (open: boolean | null) => void;

export type Denoiser = {
  /**
   * One processor for one microphone track. `onBroken` when it stops working after it started. `onGate` each time the
   * voice gate opens or closes, and null once the processor is off.
   */
  processor(onBroken: () => void, onGate: OnGate): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>;
  context: AudioContext;
  close(): void;
};

/** `work`, or a rejection when it takes too long. */
async function inTime<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} does not start`)), START_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A context that does not run gives silence, not an error: the caller must not put it in the way of a voice. */
async function running(context: AudioContext) {
  if (context.state !== 'running') await inTime(context.resume(), 'the audio context');
}

/** Rejects when this browser cannot run it. */
export async function createDenoiser(): Promise<Denoiser> {
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  try {
    await context.audioWorklet.addModule(workletUrl);
  } catch (err) {
    void context.close().catch(() => {});
    throw err;
  }
  return {
    context,
    close: () => void context.close().catch(() => {}),
    processor: (onBroken, onGate) => createProcessor(context, onBroken, onGate),
  };
}

function createProcessor(
  context: AudioContext,
  onBroken: () => void,
  onGate: OnGate,
): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let source: MediaStreamAudioSourceNode | null = null;
  let node: AudioWorkletNode | null = null;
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
      node.port.onmessage = null;
      node.disconnect();
      onGate(null);
      node.port.postMessage('stop');
    }
    for (const t of out?.stream.getTracks() ?? []) t.stop();
    source = node = out = null;
    self.processedTrack = undefined;
  };
  const init = async ({ track }: { track: MediaStreamTrack }) => {
    await running(context);
    const worklet = new AudioWorkletNode(context, 'plimail-denoise', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
    });
    node = worklet;
    // Until it says it is ready (a CSP without 'wasm-unsafe-eval' refuses it) it would send silence.
    await inTime(
      new Promise<void>((resolve, reject) => {
        worklet.port.onmessage = (e) =>
          e.data === 'ready' ? resolve() : reject(new Error('RNNoise does not load'));
        worklet.onprocessorerror = () => reject(new Error('the noise reduction stopped'));
      }),
      'the noise reduction',
    );
    worklet.onprocessorerror = onBroken;
    onGate(false);
    worklet.port.onmessage = (e) => onGate(e.data === 'open');
    source = context.createMediaStreamSource(new MediaStream([track]));
    out = context.createMediaStreamDestination();
    out.channelCount = 1;
    source.connect(worklet).connect(out);
    context.addEventListener('statechange', onState);
    self.processedTrack = out.stream.getAudioTracks()[0];
  };
  const self: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: 'plimail-denoise',
    async init(opts) {
      try {
        await init(opts);
      } catch (err) {
        await destroy();
        throw err;
      }
    },
    async restart(opts) {
      await destroy();
      await init(opts);
    },
    destroy,
  };
  return self;
}
