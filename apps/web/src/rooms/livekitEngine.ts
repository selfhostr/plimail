// The media client: livekit-client behind `RoomEngine`. Imported only when someone joins a room.
import {
  ConnectionState,
  DisconnectReason,
  LocalAudioTrack,
  type Participant,
  type RemoteParticipant,
  Room,
  RoomEvent,
  type ScreenShareCaptureOptions,
  Track,
  VideoPresets,
} from 'livekit-client';
import type { Denoiser } from './denoise.ts';
import { createSpeaking, type Voice } from './speaking.ts';
import type { CallNotice, ConnectOptions, EngineEvent, RoomEngine, RoomPerson, RoomShare } from './types.ts';

/** Text-friendly sharing: 1080p at 15 fps, detail over motion. */
const QUIET_MS = 3000;
const SHARE = { width: 1920, height: 1080, frameRate: 15 } as const;

const NOTICES = {
  mic: { denied: 'micDenied', none: 'noMic', failed: 'micFailed' },
  cam: { denied: 'camDenied', none: 'noCam', failed: 'camFailed' },
  share: { denied: 'shareDenied', none: 'shareFailed', failed: 'shareFailed' },
} as const;

export function noticeOf(err: unknown, what: keyof typeof NOTICES): CallNotice {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError')
    return NOTICES[what].denied;
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError')
    return NOTICES[what].none;
  return NOTICES[what].failed;
}

export function closedReason(
  reason: DisconnectReason | undefined,
): 'removed' | 'deleted' | 'otherDevice' | 'lost' {
  if (reason === DisconnectReason.PARTICIPANT_REMOVED) return 'removed';
  if (reason === DisconnectReason.ROOM_DELETED) return 'deleted';
  if (reason === DisconnectReason.DUPLICATE_IDENTITY) return 'otherDevice';
  return 'lost';
}

/** iPhone and iPad ignore `element.volume`: the sound has to go through Web Audio there. */
export function needsWebAudioMix(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function createLivekitEngine(): RoomEngine {
  const listeners = new Set<(e: EngineEvent) => void>();
  const emit = (e: EngineEvent) => {
    for (const l of listeners) l(e);
  };
  let deafened = false;
  let leaving = false;
  /** True once `room.connect` resolved: a disconnection before is a failed connection, not a lost call. */
  let joined = false;
  let micId: string | null = null;
  /** What the person wants of the microphone. The room is brought to it, whatever order the browser answers in. */
  let wantMic = false;
  let micChain: Promise<void> = Promise.resolve();
  /** True while our own change of the microphone runs: the mute event it raises is ours, not a manager's. */
  let ownMicChange = false;
  /** A full reconnection unpublishes and republishes the tracks, and mutes events come with it: not a manager. */
  let reconnecting = false;
  let quietUntil = 0;
  /** The camera, as the microphone: the wish, and one change at a time. */
  let wantCam = false;
  let camId: string | null = null;
  let camChain: Promise<void> = Promise.resolve();
  let wantDenoise = true;
  /** One for the call, made with the first microphone that needs it. */
  let denoiser: Promise<Denoiser> | null = null;
  /** It failed: not tried again at each opening, only when the person asks. */
  let denoiseBroken = false;
  const volumes = new Map<string, number>();
  /** The elements of the remote audio tracks, by track: `track.detach()` no longer finds them once unsubscribed. */
  const elements = new Map<string, HTMLMediaElement>();
  const audio = document.createElement('div');
  audio.hidden = true;
  document.body.append(audio);

  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    webAudioMix: needsWebAudioMix(),
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    videoCaptureDefaults: { resolution: VideoPresets.h720.resolution },
    publishDefaults: { screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: SHARE.frameRate } },
  });

  /** What a late answer of the browser left open: the microphone and the screen really stop. */
  const stopLocalTracks = () => {
    for (const pub of room.localParticipant.trackPublications.values()) pub.track?.stop();
  };

  const everyone = (): Participant[] => [room.localParticipant, ...room.remoteParticipants.values()];
  /** The camera of a person when there is a picture to show. */
  const cameraOf = (p: Participant) => {
    const pub = p.getTrackPublication(Track.Source.Camera);
    return pub?.track && !pub.isMuted ? pub : undefined;
  };
  const voiceOf = (p: Participant): Voice => ({
    identity: p.identity,
    local: p === room.localParticipant,
    muted: !p.isMicrophoneEnabled,
    track: p.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack,
    said: p.isSpeaking,
  });
  const speaking = createSpeaking(
    () => everyone().map(voiceOf),
    () => push(),
  );
  const personOf = (p: Participant): RoomPerson => ({
    identity: p.identity,
    name: p.name || p.identity,
    local: p === room.localParticipant,
    muted: !p.isMicrophoneEnabled,
    speaking: speaking.of(voiceOf(p)),
    sharing: p.isScreenShareEnabled,
    camera: cameraOf(p)?.trackSid ?? null,
  });
  const sharesOf = (p: Participant): RoomShare[] => {
    const pub = p.getTrackPublication(Track.Source.ScreenShare);
    if (!pub?.track) return [];
    return [
      {
        id: pub.trackSid,
        identity: p.identity,
        name: p.name || p.identity,
        local: p === room.localParticipant,
        hasAudio: !!p.getTrackPublication(Track.Source.ScreenShareAudio)?.track,
      },
    ];
  };
  const volumeOf = (identity: string) => (deafened ? 0 : (volumes.get(identity) ?? 1));
  const applyVolume = (p: RemoteParticipant) => {
    p.setVolume(volumeOf(p.identity), Track.Source.Microphone);
    p.setVolume(volumeOf(p.identity), Track.Source.ScreenShareAudio);
  };
  const applyAll = () => {
    for (const p of room.remoteParticipants.values()) applyVolume(p);
  };
  const push = () => {
    speaking.refresh();
    emit({
      type: 'snapshot',
      snapshot: {
        people: everyone().map(personOf),
        shares: everyone().flatMap(sharesOf),
        playbackBlocked: !room.canPlaybackAudio,
      },
    });
  };

  room
    .on(RoomEvent.ParticipantConnected, (p) => {
      applyVolume(p);
      push();
    })
    .on(RoomEvent.ParticipantDisconnected, push)
    .on(RoomEvent.ActiveSpeakersChanged, push)
    .on(RoomEvent.TrackMuted, (pub, p) => {
      if (p === room.localParticipant && pub.source === Track.Source.Camera) camStopped();
      if (p === room.localParticipant && pub.source === Track.Source.Microphone) {
        if (ownMicChange) return push();
        if (reconnecting || Date.now() < quietUntil) {
          // A reconnection's republishing, not a decision: the microphone comes back as it was wanted.
          void mic(wantMic);
        } else if (wantMic) {
          // A manager closed it (the server asks the client to mute): that becomes the wish.
          wantMic = false;
          emit({ type: 'micClosed' });
        }
      }
      push();
    })
    .on(RoomEvent.TrackUnmuted, push)
    .on(RoomEvent.TrackPublished, push)
    .on(RoomEvent.TrackUnpublished, push)
    .on(RoomEvent.LocalTrackPublished, (pub) => {
      // A full reconnection publishes the microphone again, and LiveKit drops its processor on the way.
      if (pub.source === Track.Source.Microphone) void denoise();
      push();
    })
    .on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub?.source === Track.Source.Camera) camStopped();
      push();
    })
    .on(RoomEvent.AudioPlaybackStatusChanged, push)
    .on(RoomEvent.TrackSubscribed, (track, pub, p) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach();
        elements.set(pub.trackSid, el);
        audio.append(el);
      }
      applyVolume(p);
      push();
    })
    .on(RoomEvent.TrackUnsubscribed, (track, pub) => {
      track.detach();
      elements.get(pub.trackSid)?.remove();
      elements.delete(pub.trackSid);
      push();
    })
    .on(RoomEvent.Reconnecting, () => {
      reconnecting = true;
      emit({ type: 'state', state: 'reconnecting' });
    })
    .on(RoomEvent.Reconnected, () => {
      reconnecting = false;
      quietUntil = Date.now() + QUIET_MS;
      applyAll();
      // The tracks were published again: the microphone is brought back to what was wanted, open or closed.
      void mic(wantMic);
      void cam(wantCam);
      emit({ type: 'state', state: 'connected' });
    })
    .on(RoomEvent.Disconnected, (reason) => {
      if (leaving || !joined) return;
      emit({ type: 'closed', reason: closedReason(reason) });
    });

  /** Brings the microphone to the wanted state; one change at a time, and again if the wish moved meanwhile. */
  const reconcileMic = async () => {
    for (let i = 0; i < 4 && !leaving; i++) {
      const want = wantMic;
      if (want === room.localParticipant.isMicrophoneEnabled) return;
      try {
        await room.localParticipant.setMicrophoneEnabled(
          want,
          want && micId ? { deviceId: micId } : undefined,
        );
      } catch (err) {
        wantMic = false;
        emit({ type: 'notice', notice: noticeOf(err, 'mic') });
        return;
      } finally {
        ownMicChange = false;
      }
      // The person left while the browser's prompt was open: what the answer opened is closed, not kept.
      if (leaving) return stopLocalTracks();
    }
  };
  const loadDenoiser = () => {
    denoiser ??= import('./denoise.ts').then((m) => m.createDenoiser());
    return denoiser;
  };
  /** Puts the noise reduction on the published microphone, or takes it off. Never closes the microphone. */
  const reconcileDenoise = async () => {
    const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
    if (!(track instanceof LocalAudioTrack) || leaving) return;
    const on = wantDenoise && !denoiseBroken;
    if (on === !!track.getProcessor()) return;
    try {
      if (!on) return await track.stopProcessor();
      const d = await loadDenoiser();
      if (leaving || !wantDenoise) return;
      await track.setAudioContext(d.context);
      await track.setProcessor(d.processor(denoiseFailed, speaking.gate));
    } catch {
      if (!leaving && on) denoiseFailed();
    }
  };
  const denoise = async () => {
    if (wantDenoise && !denoiseBroken) {
      // Outside the chain: closing the microphone never waits for this download.
      try {
        await loadDenoiser();
      } catch {
        return denoiseFailed();
      }
    }
    // The microphone's track is another one with it and without.
    micChain = micChain.then(reconcileDenoise).then(push);
    await micChain;
  };
  const closeDenoiser = () => {
    void denoiser?.then(
      (d) => d.close(),
      () => {},
    );
    denoiser = null;
  };
  /** The voice goes on without it, and the person is told. */
  const denoiseFailed = () => {
    if (denoiseBroken || leaving) return;
    denoiseBroken = true;
    emit({ type: 'notice', notice: 'denoiseFailed' });
    void denoise().then(closeDenoiser);
  };
  const mic = (on: boolean) => {
    wantMic = on;
    micChain = micChain.then(reconcileMic).then(push);
    if (on) void denoise();
    return micChain;
  };

  /** The camera went off without being asked (unplugged, taken by the system): it does not come back by itself. */
  const camStopped = () => {
    if (!reconnecting && Date.now() >= quietUntil) wantCam = false;
  };
  const reconcileCam = async () => {
    for (let i = 0; i < 4 && !leaving; i++) {
      const want = wantCam;
      if (want === room.localParticipant.isCameraEnabled) return;
      try {
        await room.localParticipant.setCameraEnabled(want, want && camId ? { deviceId: camId } : undefined);
      } catch (err) {
        wantCam = false;
        if (!leaving) emit({ type: 'notice', notice: noticeOf(err, 'cam') });
        return;
      }
      // Left while the browser's prompt was open: the camera it opened is closed.
      if (leaving) return stopLocalTracks();
    }
  };
  const cam = (on: boolean) => {
    wantCam = on;
    camChain = camChain.then(reconcileCam).then(push);
    return camChain;
  };

  const publishShare = async () => {
    const ownAudio =
      'restrictOwnAudio' in ((navigator.mediaDevices?.getSupportedConstraints?.() ?? {}) as object);
    const opts: ScreenShareCaptureOptions = {
      // The sound of the computer holds the voices of the call: sent back, everyone hears an echo of themselves. A
      // browser that can take this page's own sound out of it does; elsewhere only a shared tab gives its sound.
      audio: ownAudio ? { restrictOwnAudio: true } : true,
      systemAudio: ownAudio ? 'include' : 'exclude',
      selfBrowserSurface: 'exclude',
      contentHint: 'detail',
      resolution: { ...SHARE },
    };
    const tracks = await room.localParticipant.createScreenTracks(opts);
    // The picker can stay open after the person left: what it captured is stopped, not published.
    if (leaving || room.state !== ConnectionState.Connected) {
      for (const t of tracks) t.stop();
      return;
    }
    for (const t of tracks) {
      // The browser's own "stop sharing" button ends the capture: the share ends with it.
      t.mediaStreamTrack.addEventListener('ended', () => {
        void room.localParticipant.unpublishTrack(t).catch(() => {});
      });
      try {
        await room.localParticipant.publishTrack(t, {
          source: t.source,
          ...(t.kind === Track.Kind.Video
            ? { screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: SHARE.frameRate } }
            : {}),
        });
      } catch (err) {
        for (const x of tracks) x.stop();
        throw err;
      }
    }
  };

  return {
    async connect(url: string, token: string, o: ConnectOptions) {
      micId = o.micId;
      camId = o.camId;
      wantDenoise = o.denoise;
      // Fetched while the room connects, to be there when the microphone opens; a failure is told then.
      if (wantDenoise) loadDenoiser().catch(() => {});
      for (const [identity, v] of Object.entries(o.volumes)) volumes.set(identity, v);
      await room.connect(url, token);
      joined = true;
      if (o.outId) void room.switchActiveDevice('audiooutput', o.outId, false).catch(() => {});
      applyAll();
      push();
      emit({ type: 'state', state: 'connected' });
    },
    disconnect() {
      leaving = true;
      wantMic = false;
      wantCam = false;
      speaking.close();
      void room.disconnect().then(stopLocalTracks, stopLocalTracks);
      closeDenoiser();
      for (const el of elements.values()) el.remove();
      elements.clear();
      audio.remove();
    },
    setMic: mic,
    setCamera: cam,
    async setCameraDevice(id) {
      const before = camId;
      camId = id;
      // A camera that is off opens the chosen one next time.
      if (!room.localParticipant.isCameraEnabled) return;
      try {
        await room.switchActiveDevice('videoinput', id ?? 'default', id !== null);
      } catch (err) {
        camId = before;
        emit({ type: 'notice', notice: noticeOf(err, 'cam') });
        await cam(false);
      }
      push();
    },
    attachCamera(identity, el) {
      const p = everyone().find((x) => x.identity === identity);
      const track = p && cameraOf(p)?.track;
      if (!track || track.kind !== Track.Kind.Video) return () => {};
      track.attach(el);
      return () => {
        track.detach(el);
      };
    },
    setDeafened(on) {
      deafened = on;
      applyAll();
    },
    setVolume(identity, v) {
      volumes.set(identity, v);
      const p = room.remoteParticipants.get(identity);
      if (p) applyVolume(p);
    },
    async setMicDevice(id) {
      const before = micId;
      micId = id;
      if (room.state !== ConnectionState.Connected) return;
      try {
        // Exact only for a device the person picked: "default" asked exactly kills the microphone on Firefox and Safari.
        await room.switchActiveDevice('audioinput', id ?? 'default', id !== null);
      } catch (err) {
        emit({ type: 'notice', notice: noticeOf(err, 'mic') });
        micId = before;
        // Put the previous microphone back; if that fails too, the room says the microphone is off.
        try {
          await room.switchActiveDevice('audioinput', before ?? 'default', false);
        } catch {
          // The snapshot below tells the truth.
        }
      }
      push();
    },
    setDenoise(on) {
      wantDenoise = on;
      denoiseBroken = false;
      return denoise();
    },
    async setOutputDevice(id) {
      try {
        await room.switchActiveDevice('audiooutput', id ?? '', false);
      } catch {
        // The browser refused this output: the previous one stays.
      }
    },
    async startShare() {
      try {
        await publishShare();
      } catch (err) {
        emit({ type: 'notice', notice: noticeOf(err, 'share') });
      }
      push();
    },
    async stopShare() {
      try {
        await room.localParticipant.setScreenShareEnabled(false);
      } catch {
        emit({ type: 'notice', notice: 'shareFailed' });
      }
      push();
    },
    attachShare(id, el) {
      const pub = everyone()
        .map((p) => p.getTrackPublication(Track.Source.ScreenShare))
        .find((x) => x?.trackSid === id);
      const track = pub?.track;
      if (!track || track.kind !== Track.Kind.Video) return () => {};
      track.attach(el);
      return () => {
        track.detach(el);
      };
    },
    async startAudio() {
      speaking.resume();
      await room.startAudio();
      // With the Web Audio mix (iPhone, iPad) the gains only take hold once the context runs.
      applyAll();
      push();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
