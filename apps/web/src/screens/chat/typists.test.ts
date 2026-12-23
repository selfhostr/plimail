import type { WsServerEvent } from '@plimail/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveTap } from '../../app/liveTap.ts';
import { onTypingChange, sayTyping, typingIn } from './typists.ts';

const typingEvent = (event: WsServerEvent) => liveTap.onEvent?.(event);
const closed = () => {
  liveTap.send = undefined;
  liveTap.onEvent?.(null);
};

const typing = (userId: string, parentId: string | null = null, conversationId = 'c') =>
  typingEvent({ type: 'chat_typing', conversationId, parentId, userId, name: userId.toUpperCase() });
const message = (authorId: string | null, parentId?: string) =>
  typingEvent({
    type: 'chat',
    kind: 'message',
    conversationId: 'c',
    message: { conversationId: 'c', authorId, parentId },
  } as unknown as WsServerEvent);
const who = (parentId?: string, conversationId = 'c') =>
  typingIn(conversationId, parentId).map((x) => x.userId);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  closed();
  vi.useRealTimers();
});

describe('who is typing', () => {
  it('goes 7 s after the last signal, each person on their own', () => {
    typing('ann');
    vi.advanceTimersByTime(4_000);
    typing('bob');
    typing('ann');
    expect(who()).toEqual(['ann', 'bob']);
    vi.advanceTimersByTime(3_500);
    typing('bob');
    vi.advanceTimersByTime(3_499);
    expect(who()).toEqual(['ann', 'bob']);
    vi.advanceTimersByTime(1);
    expect(who()).toEqual(['bob']);
    vi.advanceTimersByTime(3_500);
    expect(who()).toEqual([]);
  });

  it('goes at once with the message of that person, in that place only', () => {
    typing('ann');
    typing('ann', 'post');
    typing('bob');
    message('ann');
    expect(who()).toEqual(['bob']);
    expect(who('post')).toEqual(['ann']);
    message(null);
    expect(who()).toEqual(['bob']);
    message('ann', 'post');
    expect(who('post')).toEqual([]);
    // Typing again after it starts afresh: the timer of the first time is gone.
    vi.advanceTimersByTime(5_000);
    typing('ann');
    vi.advanceTimersByTime(3_000);
    expect(who()).toEqual(['ann']);
  });

  it('keeps conversations and posts apart, and tells only when the list changes', () => {
    const told = vi.fn();
    const off = onTypingChange(told);
    typing('ann');
    const list = typingIn('c');
    typing('ann');
    expect(told).toHaveBeenCalledTimes(1);
    expect(typingIn('c')).toBe(list);
    expect(who('post')).toEqual([]);
    expect(who(undefined, 'other')).toEqual([]);
    off();
  });

  it('is forgotten with the socket of the user', () => {
    typing('ann');
    closed();
    expect(who()).toEqual([]);
  });
});

describe('what this tab says', () => {
  it('leaves at most every 4 s per conversation or post', () => {
    const send = vi.fn(() => true);
    liveTap.send = send;
    sayTyping('c');
    vi.advanceTimersByTime(3_999);
    sayTyping('c');
    expect(send.mock.calls).toEqual([[{ type: 'typing', conversationId: 'c' }]]);
    sayTyping('c', 'post');
    expect(send).toHaveBeenLastCalledWith({ type: 'typing', conversationId: 'c', parentId: 'post' });
    vi.advanceTimersByTime(1);
    sayTyping('c');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('is tried again at the next key when no socket took it', () => {
    let up = false;
    const send = vi.fn(() => up);
    liveTap.send = send;
    sayTyping('c');
    up = true;
    sayTyping('c');
    sayTyping('c');
    expect(send).toHaveBeenCalledTimes(2);
  });
});
