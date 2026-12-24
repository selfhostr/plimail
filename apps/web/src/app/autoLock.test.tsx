import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCallLive } from '../rooms/callStore.ts';
import { autoLockMs, CALL_IDLE_MS, useAutoLock } from './autoLock.ts';

describe('autoLockMs', () => {
  it('reads the number and the text the old backend stored', () => {
    expect(autoLockMs(15)).toBe(15 * 60_000);
    expect(autoLockMs('30')).toBe(30 * 60_000);
    expect(autoLockMs(' 5 ')).toBe(5 * 60_000);
  });
  it('is off for zero, nothing and junk', () => {
    for (const v of [0, '0', undefined, null, '', 'abc', -3, Number.NaN]) expect(autoLockMs(v)).toBe(0);
  });
});

describe('useAutoLock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('locks once the idle time has passed, and not before', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: true, ms: 60_000, onLock }));
    vi.advanceTimersByTime(30_000);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(31_000);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('locks on the first move of the mouse after a sleep in which no timer ran', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: true, ms: 60_000, onLock }));
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    window.dispatchEvent(new Event('mousemove'));
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('starts the count again on input', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: true, ms: 60_000, onLock }));
    vi.advanceTimersByTime(50_000);
    window.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(50_000);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20_000);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('holds the lock during a call, and counts the whole delay again when it ends', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: true, ms: 60_000, onLock }));
    vi.advanceTimersByTime(30_000);
    act(() => setCallLive(true));
    vi.advanceTimersByTime(10 * 60_000);
    expect(onLock).not.toHaveBeenCalled();
    act(() => setCallLive(false));
    vi.advanceTimersByTime(59_000); // the 30 s before the call do not count
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('still locks a call left open and forgotten, after the longer delay', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: true, ms: 60_000, onLock }));
    act(() => setCallLive(true));
    vi.advanceTimersByTime(CALL_IDLE_MS - 20_000);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40_000);
    expect(onLock).toHaveBeenCalledTimes(1);
    act(() => setCallLive(false));
  });

  it('does nothing when disabled', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: false, ms: 60_000, onLock }));
    vi.advanceTimersByTime(10 * 60_000);
    expect(onLock).not.toHaveBeenCalled();
  });
});
