import { describe, expect, it, vi } from 'vitest';
import { applyBadge, badgeTotal, iconTotal } from './badge.ts';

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

describe('the number of the icon', () => {
  const none = { mail: false, chat: false };
  it('adds mail and chat', () => {
    expect(badgeTotal(3, 4, none)).toBe(7);
    expect(badgeTotal(0, 0, none)).toBe(0);
  });
  it('counts no organisation as no chat', () => {
    expect(badgeTotal(3, 'none', none)).toBe(3);
  });
  it('waits for a part still loading instead of showing the other alone', () => {
    expect(badgeTotal(3, 'unknown', none)).toBeUndefined();
    expect(badgeTotal('unknown', 4, none)).toBeUndefined();
    expect(badgeTotal('unknown', 'unknown', none)).toBeUndefined();
  });
  it('does not let a failed part blank the other', () => {
    expect(badgeTotal(3, 'unknown', { mail: false, chat: true })).toBe(3);
    expect(badgeTotal('unknown', 4, { mail: true, chat: false })).toBe(4);
    expect(badgeTotal('unknown', 'unknown', { mail: true, chat: true })).toBeUndefined();
  });
});

describe('the badge switched off', () => {
  it('shows nothing from the open app, whatever the counts', () => {
    expect(iconTotal(true, 12)).toBe(0);
    expect(iconTotal(false, 12)).toBe(12);
    const nav = { setAppBadge: vi.fn(), clearAppBadge: vi.fn().mockResolvedValue(undefined) };
    applyBadge(iconTotal(true, 12), nav);
    expect(nav.setAppBadge).not.toHaveBeenCalled();
    expect(nav.clearAppBadge).toHaveBeenCalled();
  });
});
