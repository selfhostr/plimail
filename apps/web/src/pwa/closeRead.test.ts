import { describe, expect, it, vi } from 'vitest';
import { closeNotifications, readIds } from './closeRead.ts';
import { openPathOf } from './usePwa.ts';

describe('notifications of read mail', () => {
  it('picks the messages an event marks as read, and only those', () => {
    const event = {
      type: 'message_flags',
      changes: [
        { id: 'a', is_read: true },
        { id: 'b', is_read: false },
        { id: 'c', is_starred: true },
      ],
    };
    expect(readIds(event)).toEqual(['a']);
    expect(readIds({ type: 'new_messages' })).toEqual([]);
  });

  it('closes the notification tagged with each message', async () => {
    const close = vi.fn();
    const getNotifications = vi.fn(async ({ tag }: { tag?: string }) => (tag === 'msg:a' ? [{ close }] : []));
    expect(await closeNotifications(['a', 'z'], { getNotifications })).toBe(1);
    expect(getNotifications).toHaveBeenCalledWith({ tag: 'msg:a' });
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('a click on a notification', () => {
  it('opens only a path of this site', () => {
    expect(openPathOf({ type: 'OPEN', path: '/mail?m=1' })).toBe('/mail?m=1');
    expect(openPathOf({ type: 'OPEN', path: '//evil.test' })).toBeNull();
    expect(openPathOf({ type: 'OPEN', path: 'https://evil.test' })).toBeNull();
    expect(openPathOf({ type: 'OTHER', path: '/mail' })).toBeNull();
    expect(openPathOf(null)).toBeNull();
  });
});
