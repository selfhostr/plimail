import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoLockMs, useAutoLock } from './autoLock.ts';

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

  it('does nothing when disabled', () => {
    const onLock = vi.fn();
    renderHook(() => useAutoLock({ enabled: false, ms: 60_000, onLock }));
    vi.advanceTimersByTime(10 * 60_000);
    expect(onLock).not.toHaveBeenCalled();
  });
});
