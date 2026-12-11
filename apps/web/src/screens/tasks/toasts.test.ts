import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeToast, holdToast, releaseToast, toastItems } from '../../toast/store.ts';
import { clearToasts, pushToast, UNDO_MS, undoCurrentToast } from './toasts.ts';

const make = (label: string, log: string[]) => ({
  message: label,
  undoLabel: 'Annuler',
  undo: () => log.push(`undo ${label}`),
  commit: () => log.push(`commit ${label}`),
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  clearToasts();
  vi.useRealTimers();
});

describe('toasts', () => {
  it('commits when the time is up, once', () => {
    const log: string[] = [];
    pushToast(make('a', log));
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(log).toEqual([]);
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(UNDO_MS * 2);
    expect(log).toEqual(['commit a']);
  });

  it('undoes without committing', () => {
    const log: string[] = [];
    const id = pushToast(make('a', log));
    toastItems()[0]?.actions?.[0]?.run();
    closeToast(id, 'acted');
    vi.advanceTimersByTime(UNDO_MS * 2);
    expect(log).toEqual(['undo a']);
  });

  it('commits the one a newer notice replaces, and times only the new one', () => {
    const log: string[] = [];
    pushToast(make('a', log));
    vi.advanceTimersByTime(UNDO_MS - 100);
    pushToast(make('b', log));
    expect(log).toEqual(['commit a']);
    vi.advanceTimersByTime(200);
    expect(log).toEqual(['commit a']);
    vi.advanceTimersByTime(UNDO_MS);
    expect(log).toEqual(['commit a', 'commit b']);
  });

  it('waits while the pointer is on it, then gives the full time again', () => {
    const log: string[] = [];
    pushToast(make('a', log));
    vi.advanceTimersByTime(UNDO_MS - 1);
    holdToast(toastItems()[0]?.id ?? 0);
    vi.advanceTimersByTime(UNDO_MS * 3);
    expect(log).toEqual([]);
    releaseToast(toastItems()[0]?.id ?? 0);
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(log).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(log).toEqual(['commit a']);
  });

  it('undoes the notice on screen, and says when there is none', () => {
    const log: string[] = [];
    expect(undoCurrentToast()).toBe(false);
    pushToast(make('a', log));
    expect(undoCurrentToast()).toBe(true);
    expect(undoCurrentToast()).toBe(false);
    expect(log).toEqual(['undo a']);
  });
});
