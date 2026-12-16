import type { WsServerEvent } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { forgetOwnFlags, isOwnFlagEcho, noteOwnFlags, OWN_FLAG_MS } from './ownFlags.ts';

const A = '00000000-0000-4000-8000-000000000101';
const flags = (
  ...changes: Array<{ id: string; is_read?: boolean; is_starred?: boolean; is_answered?: boolean }>
): WsServerEvent => ({
  type: 'message_flags',
  accountId: A,
  changes,
});

describe('isOwnFlagEcho', () => {
  it('recognises the event that repeats a change just made', () => {
    forgetOwnFlags();
    noteOwnFlags(['m1', 'm2'], { is_read: true }, 1_000);
    expect(isOwnFlagEcho(flags({ id: 'm1', is_read: true }, { id: 'm2', is_read: true }), 2_000)).toBe(true);
  });

  it('not when another client changed it the other way, or a message that was not touched here', () => {
    forgetOwnFlags();
    noteOwnFlags(['m1'], { is_read: true }, 1_000);
    expect(isOwnFlagEcho(flags({ id: 'm1', is_read: false }), 2_000)).toBe(false);
    expect(isOwnFlagEcho(flags({ id: 'm1', is_read: true }, { id: 'm9', is_read: true }), 2_000)).toBe(false);
    expect(isOwnFlagEcho(flags({ id: 'm1', is_starred: true }), 2_000)).toBe(false);
  });

  it('not for a reply mark on a mail just read here: the threaded rows must take it from the server', () => {
    forgetOwnFlags();
    noteOwnFlags(['m1'], { is_read: true }, 1_000);
    expect(isOwnFlagEcho(flags({ id: 'm1', is_answered: true }), 2_000)).toBe(false);
  });

  it('not once the window has passed, and not for other events', () => {
    forgetOwnFlags();
    noteOwnFlags(['m1'], { is_starred: true }, 1_000);
    expect(isOwnFlagEcho(flags({ id: 'm1', is_starred: true }), 1_000 + OWN_FLAG_MS + 1)).toBe(false);
    expect(isOwnFlagEcho({ type: 'folder_counts', accountId: A }, 2_000)).toBe(false);
  });
});
