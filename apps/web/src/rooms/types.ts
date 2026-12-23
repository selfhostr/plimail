// The seam between the call (controller.ts) and the media client. livekit-client sits behind `RoomEngine`
// (livekitEngine.ts); tests and the mock build use a fake (fakeEngine.ts). Types only: nothing here is loaded
// with the first screen.

/** Why a call ended or could not start. */
export type CallProblem =
  | 'full'
  | 'forbidden'
  | 'gone'
  | 'unreachable'
  | 'rateLimited'
  | 'unavailable'
  | 'removed'
  | 'deleted'
  | 'otherDevice'
  | 'lost'
  | 'failed';

/** Something that went wrong without ending the call. */
export type CallNotice =
  | 'micDenied'
  | 'noMic'
  | 'micFailed'
  | 'shareDenied'
  | 'shareFailed'
  | 'audioFailed'
  | 'denoiseFailed';

export type RoomPerson = {
  identity: string;
  name: string;
  local: boolean;
  /** No open microphone. */
  muted: boolean;
  speaking: boolean;
  sharing: boolean;
};

export type RoomShare = {
  id: string;
  identity: string;
  name: string;
  local: boolean;
  hasAudio: boolean;
};

export type Snapshot = { people: RoomPerson[]; shares: RoomShare[]; playbackBlocked: boolean };

export type EngineEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'state'; state: 'connected' | 'reconnecting' }
  | { type: 'closed'; reason: 'removed' | 'deleted' | 'otherDevice' | 'lost' }
  | { type: 'notice'; notice: CallNotice }
  /** A manager closed the microphone: the wish is now "closed". Never sent for a reconnection's republishing. */
  | { type: 'micClosed' };

export type ConnectOptions = {
  micId: string | null;
  outId: string | null;
  /** The noise reduction of the microphone. */
  denoise: boolean;
  /** Saved local volume per identity, applied before anyone is heard. */
  volumes: Record<string, number>;
};

export interface RoomEngine {
  /**
   * Rejects when the media server cannot be reached. Does not open the microphone: the controller asks for it with
   * `setMic(true)` once the room is joined.
   */
  connect(url: string, token: string, options: ConnectOptions): Promise<void>;
  /** Leaves the room. No `closed` event follows. */
  disconnect(): void;
  /**
   * Wants the microphone open or closed. The engine keeps the wanted state: asking to close while an opening waits on
   * the browser's permission prompt closes it as soon as the opening settles. A refused or missing microphone is a
   * `notice`, not a rejection.
   */
  setMic(on: boolean): Promise<void>;
  /** Silences everyone locally. */
  setDeafened(on: boolean): void;
  /** `volume` from 0 to 1 for one person. */
  setVolume(identity: string, volume: number): void;
  setMicDevice(id: string | null): Promise<void>;
  /**
   * The noise reduction of the own microphone, during a call too. When it cannot run the microphone stays as it is and
   * a `denoiseFailed` notice says so.
   */
  setDenoise(on: boolean): Promise<void>;
  setOutputDevice(id: string | null): Promise<void>;
  startShare(): Promise<void>;
  stopShare(): Promise<void>;
  /** Puts the video of a share in `el`; returns what removes it. */
  attachShare(id: string, el: HTMLVideoElement): () => void;
  /** Starts the sound the browser blocked until a click. */
  startAudio(): Promise<void>;
  subscribe(listener: (e: EngineEvent) => void): () => void;
}

export type ActiveCall = { id: string; name: string };
