import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dismissUndo,
  flushHeld,
  holdAction,
  offerUndo,
  resetUndo,
  setUndoNotices,
  UNDO_MS,
  undoLast,
} from './undo.ts';

function held(ids: string[]) {
  const log: string[] = [];
  holdAction({
    label: 'Mail archivé.',
    ids,
    apply: () => log.push('apply'),
    revert: () => log.push('revert'),
    commit: async () => {
      log.push('commit');
    },
  });
  return log;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetUndo();
  vi.useRealTimers();
});

describe('undo notices off', () => {
  afterEach(() => setUndoNotices(true));
  it('sends a held action at once and offers nothing', async () => {
    setUndoNotices(false);
    const log = held(['a']);
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toEqual(['apply', 'commit']);
    expect(undoLast()).toBe(false);
    const undone = vi.fn();
    offerUndo('Mail suivi.', undone);
    expect(undoLast()).toBe(false);
    expect(undone).not.toHaveBeenCalled();
  });
});

describe('undo', () => {
  it('applies a held action at once and sends it only when the time is up', async () => {
    const log = held(['a']);
    expect(log).toEqual(['apply']);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(log).toEqual(['apply']);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(['apply', 'commit']);
    expect(undoLast()).toBe(false);
  });

  it('takes a held action back without sending it', async () => {
    const log = held(['a']);
    expect(undoLast()).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(log).toEqual(['apply', 'revert']);
  });

  it('sends the held action when another one comes, and undoes only the last', async () => {
    const first = held(['a']);
    const second = held(['b']);
    await vi.advanceTimersByTimeAsync(0);
    expect(first).toEqual(['apply', 'commit']);
    expect(undoLast()).toBe(true);
    expect(second).toEqual(['apply', 'revert']);
    expect(first).toEqual(['apply', 'commit']);
  });

  it('sends at once when the bar is closed or the page hides', async () => {
    const closed = held(['a']);
    dismissUndo();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toEqual(['apply', 'commit']);
    const hiddenPage = held(['b']);
    flushHeld();
    await vi.advanceTimersByTimeAsync(0);
    expect(hiddenPage).toEqual(['apply', 'commit']);
    expect(undoLast()).toBe(false);
  });

  it('undoes an action already sent by running its opposite, until the bar goes', async () => {
    const undo = vi.fn();
    offerUndo('Mail suivi.', undo);
    expect(undoLast()).toBe(true);
    expect(undo).toHaveBeenCalledOnce();
    offerUndo('Mail suivi.', undo);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(undoLast()).toBe(false);
  });
});
