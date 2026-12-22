// The media client: livekit-client behind `RoomEngine`. Imported only when someone joins a room.
import {
  ConnectionState,
  DisconnectReason,
  type LocalParticipant,
  type Participant,
  type RemoteParticipant,
  Room,
  RoomEvent,
  Track,
} from 'livekit-client';
import type { CallNotice, ConnectOptions, EngineEvent, RoomEngine, RoomPerson, RoomShare } from './types.ts';

/** Text-friendly sharing: 1080p at 15 fps, detail over motion. */
const SHARE = { width: 1920, height: 1080, frameRate: 15 } as const;

export function noticeOf(err: unknown, share: boolean): CallNotice {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError')
    return share ? 'shareDenied' : 'micDenied';
  if (
    !share &&
    (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError')
  )
    return 'noMic';
  return share ? 'shareFailed' : 'micFailed';
}

export function closedReason(
  reason: DisconnectReason | undefined,
): 'removed' | 'deleted' | 'otherDevice' | 'lost' {
  if (reason === DisconnectReason.PARTICIPANT_REMOVED) return 'removed';
  if (reason === DisconnectReason.ROOM_DELETED) return 'deleted';
  if (reason === DisconnectReason.DUPLICATE_IDENTITY) return 'otherDevice';
  return 'lost';
}

export function createLivekitEngine(): RoomEngine {
  const listeners = new Set<(e: EngineEvent) => void>();
  const emit = (e: EngineEvent) => {
    for (const l of listeners) l(e);
  };
  let deafened = false;
  let leaving = false;
  let micId: string | null = null;
  const volumes = new Map<string, number>();
  const audio = document.createElement('div');
  audio.hidden = true;
  document.body.append(audio);

  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    publishDefaults: { screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: SHARE.frameRate } },
  });

  const everyone = (): Participant[] => [room.localParticipant, ...room.remoteParticipants.values()];
  const personOf = (p: Participant): RoomPerson => ({
    identity: p.identity,
    name: p.name || p.identity,
    local: p === room.localParticipant,
    muted: !p.isMicrophoneEnabled,
    speaking: p.isSpeaking,
    sharing: p.isScreenShareEnabled,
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
  const push = () =>
    emit({
      type: 'snapshot',
      snapshot: {
        people: everyone().map(personOf),
        shares: everyone().flatMap(sharesOf),
        playbackBlocked: !room.canPlaybackAudio,
      },
    });

  room
    .on(RoomEvent.ParticipantConnected, (p) => {
      applyVolume(p);
      push();
    })
    .on(RoomEvent.ParticipantDisconnected, push)
    .on(RoomEvent.ActiveSpeakersChanged, push)
    .on(RoomEvent.TrackMuted, push)
    .on(RoomEvent.TrackUnmuted, push)
    .on(RoomEvent.TrackPublished, push)
    .on(RoomEvent.TrackUnpublished, push)
    .on(RoomEvent.LocalTrackPublished, push)
    .on(RoomEvent.LocalTrackUnpublished, push)
    .on(RoomEvent.AudioPlaybackStatusChanged, push)
    .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
      if (track.kind === Track.Kind.Audio) audio.append(track.attach());
      applyVolume(p);
      push();
    })
    .on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const el of track.detach()) el.remove();
      push();
    })
    .on(RoomEvent.Reconnecting, () => emit({ type: 'state', state: 'reconnecting' }))
    .on(RoomEvent.Reconnected, () => emit({ type: 'state', state: 'connected' }))
    .on(RoomEvent.Disconnected, (reason) => {
      if (leaving) return;
      emit({ type: 'closed', reason: closedReason(reason) });
    });

  const mic = async (on: boolean) => {
    try {
      await room.localParticipant.setMicrophoneEnabled(on, micId ? { deviceId: micId } : undefined);
    } catch (err) {
      emit({ type: 'notice', notice: noticeOf(err, false) });
    }
    push();
  };

  return {
    async connect(url: string, token: string, o: ConnectOptions) {
      micId = o.micId;
      await room.connect(url, token);
      if (o.outId) void room.switchActiveDevice('audiooutput', o.outId).catch(() => {});
      push();
      emit({ type: 'state', state: 'connected' });
      await mic(true);
    },
    disconnect() {
      leaving = true;
      void room.disconnect();
      audio.remove();
    },
    setMic: mic,
    setDeafened(on) {
      deafened = on;
      for (const p of room.remoteParticipants.values()) applyVolume(p);
    },
    setVolume(identity, v) {
      volumes.set(identity, v);
      const p = room.remoteParticipants.get(identity);
      if (p) applyVolume(p);
    },
    async setMicDevice(id) {
      if (room.state !== ConnectionState.Connected) return;
      try {
        micId = id;
        await room.switchActiveDevice('audioinput', id ?? 'default');
      } catch (err) {
        emit({ type: 'notice', notice: noticeOf(err, false) });
      }
    },
    async setOutputDevice(id) {
      try {
        await room.switchActiveDevice('audiooutput', id ?? 'default');
      } catch {
        // The browser refused this output: the previous one stays.
      }
    },
    async startShare() {
      try {
        await room.localParticipant.setScreenShareEnabled(
          true,
          {
            audio: true,
            systemAudio: 'include',
            selfBrowserSurface: 'exclude',
            contentHint: 'detail',
            resolution: { ...SHARE },
          },
          { screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: SHARE.frameRate } },
        );
      } catch (err) {
        emit({ type: 'notice', notice: noticeOf(err, true) });
      }
      push();
    },
    async stopShare() {
      await room.localParticipant.setScreenShareEnabled(false);
      push();
    },
    attachShare(id, el) {
      const pub = everyone()
        .map((p: Participant | LocalParticipant) => p.getTrackPublication(Track.Source.ScreenShare))
        .find((x) => x?.trackSid === id);
      const track = pub?.track;
      if (!track || track.kind !== Track.Kind.Video) return () => {};
      track.attach(el);
      return () => {
        track.detach(el);
      };
    },
    async startAudio() {
      await room.startAudio();
      push();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
