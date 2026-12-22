// The media of the mock build and of the Playwright scenarios: no server, no network. Who is in the room comes
// from the mock server (mocks/chatRooms.ts, driven by `window.__mockRooms`); a share is a canvas drawn here.
// `localStorage['plimail.mock.micDenied']` = `1` refuses the microphone, `noMic` = `1` has none,
// `shareDenied` = `1` refuses the screen; `playbackBlocked` = `1` starts with the browser's autoplay block.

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
      })),
      shares,
      playbackBlocked: blocked,
    };
  };
  const push = () => emit({ type: 'snapshot', snapshot: snapshot() });

  return {
    async connect() {
      stop = mockRooms.listen((e) => {
        if (e.type === 'roster') push();
        else emit({ type: 'closed', reason: e.reason });
      });
      push();
      emit({ type: 'state', state: 'connected' });
      if (flag('micDenied')) {
        mockRooms.setMine({ muted: true });
        emit({ type: 'notice', notice: 'micDenied' });
      } else if (flag('noMic')) {
        mockRooms.setMine({ muted: true });
        emit({ type: 'notice', notice: 'noMic' });
      }
    },
    disconnect() {
      stop?.();
      stop = null;
      mockRooms.left();
    },
    async setMic(on) {
      if (on && flag('micDenied')) {
        emit({ type: 'notice', notice: 'micDenied' });
        return;
      }
      mockRooms.setMine({ muted: !on });
    },
    setDeafened() {},
    setVolume() {},
    async setMicDevice() {},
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
      void el.play?.().catch(() => {});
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
