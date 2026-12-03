import { describe, expect, it, vi } from 'vitest';
import { applyBadge } from './badge.ts';

describe('the unread badge', () => {
  it('sets the icon badge', () => {
    const nav = { setAppBadge: vi.fn().mockResolvedValue(undefined), clearAppBadge: vi.fn() };
    applyBadge(7, nav);
    expect(nav.setAppBadge).toHaveBeenCalledWith(7);
  });

  it('clears it at zero', () => {
    const nav = { setAppBadge: vi.fn(), clearAppBadge: vi.fn().mockResolvedValue(undefined) };
    applyBadge(0, nav);
    expect(nav.clearAppBadge).toHaveBeenCalled();
  });

  it('does nothing when the browser has no Badging API, and survives a refusal', async () => {
    expect(() => applyBadge(120, {})).not.toThrow();
    const nav = { setAppBadge: vi.fn().mockRejectedValue(new Error('denied')) };
    expect(() => applyBadge(2, nav)).not.toThrow();
    await Promise.resolve();
  });
});
