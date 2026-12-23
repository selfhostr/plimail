// The media of the mock build and of the Playwright scenarios: no server, no network. Who is in the room comes
// from the mock server (mocks/chatRooms.ts, driven by `window.__mockRooms`); a share is a canvas drawn here.
// `localStorage['plimail.mock.micDenied']` = `1` refuses the microphone, `noMic` = `1` has none,
// `shareDenied` = `1` refuses the screen, `camDenied` = `1` the camera; `playbackBlocked` = `1` starts with the browser's autoplay block.

import { mockRooms } from '../mocks/chatRooms.ts';
import * as fx from '../mocks/fixtures.ts';
import type { EngineEvent, RoomEngine, RoomShare, Snapshot } from './types.ts';

const flag = (name: string) => {
  try {
    return localStorage.getItem(`plimail.mock.${name}`) === '1';
  } catch {
    return false;
  }
};

export function createFakeEngine(): RoomEngine {
  const listeners = new Set<(e: EngineEvent) => void>();
  const emit = (e: EngineEvent) => {
    for (const l of listeners) l(e);
  };
  let stop: (() => void) | null = null;
  let blocked = flag('playbackBlocked');
  /** What the caller asked of the microphone. */
  let myMuted = false;

  const snapshot = (): Snapshot => {
    const roster = mockRooms.roster();
    const shares: RoomShare[] = roster
      .filter((p) => p.sharingScreen)
      .map((p) => ({
        id: `share-${p.identity}`,
        identity: p.identity,
        name: p.name,
        local: p.identity === fx.me.id,
        hasAudio: false,
      }));
    return {
      people: roster.map((p) => ({
        identity: p.identity,
        name: p.name,
        local: p.identity === fx.me.id,
        muted: p.muted,
        speaking: p.speaking,
        sharing: p.sharingScreen,
        camera: p.camera ? `cam-${p.identity}` : null,
      })),
      shares,
      playbackBlocked: blocked,
    };
  };
  const push = () => emit({ type: 'snapshot', snapshot: snapshot() });

  return {
    async connect() {
      stop = mockRooms.listen((e) => {
        if (e.type === 'roster') {
          // A manager's mute: the roster says muted while the caller did not ask for it.
          const me = mockRooms.roster().find((p) => p.identity === fx.me.id);
          if (me?.muted && !myMuted) {
            myMuted = true;
            emit({ type: 'micClosed' });
          }
          push();
        } else emit({ type: 'closed', reason: e.reason });
      });
      push();
      emit({ type: 'state', state: 'connected' });
    },
    disconnect() {
      stop?.();
      stop = null;
      mockRooms.left();
    },
    async setMic(on) {
      myMuted = !on;
      if (on && (flag('micDenied') || flag('noMic'))) {
        mockRooms.setMine({ muted: true });
        emit({ type: 'notice', notice: flag('micDenied') ? 'micDenied' : 'noMic' });
        return;
      }
      mockRooms.setMine({ muted: !on });
    },
    setDeafened() {},
    setVolume() {},
    async setMicDevice() {},
    async setDenoise() {},
    async setOutputDevice() {},
    async startShare() {
      if (flag('shareDenied')) {
        emit({ type: 'notice', notice: 'shareDenied' });
        return;
      }
      mockRooms.setMine({ sharingScreen: true });
    },
    async stopShare() {
      mockRooms.setMine({ sharingScreen: false });
    },
    async setCamera(on) {
      if (on && flag('camDenied')) {
        emit({ type: 'notice', notice: 'camDenied' });
        return;
      }
      mockRooms.setMine({ camera: on });
    },
    async setCameraDevice() {},
    attachCamera(identity, el) {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const g = canvas.getContext('2d');
      const hue = [...identity].reduce((n, c) => (n * 7 + c.charCodeAt(0)) % 360, 0);
      if (g) {
        g.fillStyle = `hsl(${hue} 25% 32%)`;
        g.fillRect(0, 0, 640, 360);
        g.fillStyle = `hsl(${hue} 30% 62%)`;
        g.beginPath();
        g.arc(320, 150, 70, 0, 7);
        g.ellipse(320, 360, 150, 120, 0, 0, 7);
        g.fill();
      }
      if (typeof canvas.captureStream === 'function') el.srcObject = canvas.captureStream(5);
      void el.play?.()?.catch(() => {});
      return () => {
        el.srcObject = null;
      };
    },
    attachShare(id, el) {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const g = canvas.getContext('2d');
      const who = id.replace('share-', '');
      const hue = [...who].reduce((n, c) => (n + c.charCodeAt(0)) % 360, 0);
      const draw = () => {
        if (!g) return;
        g.fillStyle = `hsl(${hue} 30% 16%)`;
        g.fillRect(0, 0, 1280, 720);
        g.fillStyle = `hsl(${hue} 40% 24%)`;
        g.fillRect(0, 0, 1280, 56);
        g.fillStyle = '#e8e8e8';
        g.font = '28px monospace';
        for (let i = 0; i < 14; i++)
          g.fillText(
            `${String(i + 1).padStart(2, '0')}  const total = items.reduce((a, b) => a + b.price, 0);`,
            48,
            110 + i * 40,
          );
      };
      draw();
      const canCapture = typeof canvas.captureStream === 'function';
      if (canCapture) el.srcObject = canvas.captureStream(5);
      void el.play?.()?.catch(() => {});
      return () => {
        el.srcObject = null;
      };
    },
    async startAudio() {
      blocked = false;
      push();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
