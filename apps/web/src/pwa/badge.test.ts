import { describe, expect, it, vi } from 'vitest';
import { applyBadge } from './badge.ts';

describe('the unread badge', () => {
  it('sets the icon badge and the tab title', () => {
    const nav = { setAppBadge: vi.fn().mockResolvedValue(undefined), clearAppBadge: vi.fn() };
    const doc = { title: '' };
    applyBadge(7, nav, doc);
    expect(nav.setAppBadge).toHaveBeenCalledWith(7);
    expect(doc.title).toBe('(7) Plimail');
  });

  it('clears both at zero', () => {
    const nav = { setAppBadge: vi.fn(), clearAppBadge: vi.fn().mockResolvedValue(undefined) };
    const doc = { title: '(3) Plimail' };
    applyBadge(0, nav, doc);
    expect(nav.clearAppBadge).toHaveBeenCalled();
    expect(doc.title).toBe('Plimail');
  });

  it('keeps the title when the browser has no Badging API or refuses it', async () => {
    const doc = { title: '' };
    applyBadge(120, {}, doc);
    expect(doc.title).toBe('(99+) Plimail');
    const nav = { setAppBadge: vi.fn().mockRejectedValue(new Error('denied')) };
    expect(() => applyBadge(2, nav, doc)).not.toThrow();
    await Promise.resolve();
  });
});
