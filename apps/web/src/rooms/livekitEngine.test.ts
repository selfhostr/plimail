// The parts of the livekit engine that do not need a server: how its errors and disconnections are read.
import { DisconnectReason } from 'livekit-client';
import { describe, expect, it } from 'vitest';
import { closedReason, noticeOf } from './livekitEngine.ts';

const named = (name: string) => Object.assign(new Error(name), { name });

describe('noticeOf', () => {
  it('reads a refused microphone, a missing one, and anything else', () => {
    expect(noticeOf(named('NotAllowedError'), false)).toBe('micDenied');
    expect(noticeOf(named('NotFoundError'), false)).toBe('noMic');
    expect(noticeOf(named('NotReadableError'), false)).toBe('micFailed');
  });

  it('reads a refused screen, and a share that cannot start', () => {
    expect(noticeOf(named('NotAllowedError'), true)).toBe('shareDenied');
    expect(noticeOf(named('NotFoundError'), true)).toBe('shareFailed');
    expect(noticeOf('x', true)).toBe('shareFailed');
  });
});

describe('closedReason', () => {
  it('tells a manager from a deleted room, another device and a lost connection', () => {
    expect(closedReason(DisconnectReason.PARTICIPANT_REMOVED)).toBe('removed');
    expect(closedReason(DisconnectReason.ROOM_DELETED)).toBe('deleted');
    expect(closedReason(DisconnectReason.DUPLICATE_IDENTITY)).toBe('otherDevice');
    expect(closedReason(DisconnectReason.SERVER_SHUTDOWN)).toBe('lost');
    expect(closedReason(undefined)).toBe('lost');
  });
});
