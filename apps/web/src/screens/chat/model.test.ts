import type { ChatMessage } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { groupMessages, initials, insertMention, mentionAt, splitMentions } from './model.ts';

const msg = (id: string, at: string, author: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  seq: id,
  conversationId: 'c',
  authorId: author,
  authorName: author,
  webhookId: null,
  webhook: false,
  text: id,
  card: null,
  mentions: [],
  createdAt: at,
  ...extra,
});

describe('groupMessages', () => {
  it('groups by day, author and pause', () => {
    const days = groupMessages([
      msg('1', '2026-12-16T09:00:00+01:00', 'ann'),
      msg('2', '2026-12-16T09:01:00+01:00', 'ann'),
      msg('3', '2026-12-16T09:02:00+01:00', 'bob'),
      msg('4', '2026-12-16T09:30:00+01:00', 'bob'),
      msg('5', '2026-12-17T09:00:00+01:00', 'bob'),
      msg('6', '2026-12-17T09:01:00+01:00', 'hook', { authorId: null, webhook: true, webhookId: 'w' }),
    ]);
    expect(days.map((d) => d.groups.map((g) => g.messages.map((m) => m.id)))).toEqual([
      [['1', '2'], ['3'], ['4']],
      [['5'], ['6']],
    ]);
    expect(days[1]?.groups[1]?.webhook).toBe(true);
  });
});

describe('splitMentions', () => {
  it('finds whole usernames only', () => {
    expect(splitMentions('Salut @Ann et @annie, ann@x.ch', ['ann', 'annie'], 'annie')).toEqual([
      { text: 'Salut ' },
      { text: '@Ann', mention: { username: 'ann', self: false } },
      { text: ' et ' },
      { text: '@annie', mention: { username: 'annie', self: true } },
      { text: ', ann@x.ch' },
    ]);
  });
  it('leaves a longer word alone', () => {
    expect(splitMentions('@anna @ann_x', ['ann'])).toEqual([{ text: '@anna @ann_x' }]);
  });
  it('takes a sentence-ending dot as the end of the name, as the server does', () => {
    expect(splitMentions('merci @ann.', ['ann'])).toEqual([
      { text: 'merci ' },
      { text: '@ann', mention: { username: 'ann', self: false } },
      { text: '.' },
    ]);
    expect(splitMentions('@ann.b', ['ann'])).toEqual([{ text: '@ann.b' }]);
  });
});

describe('mention typing', () => {
  it('reads the @word at the caret and replaces it', () => {
    const at = mentionAt('Bonjour @no', 11);
    expect(at).toEqual({ start: 8, query: 'no' });
    expect(insertMention('Bonjour @no', at as never, 'noe')).toEqual({ text: 'Bonjour @noe ', caret: 13 });
    expect(mentionAt('mail@x', 6)).toBeNull();
  });
  it('makes initials', () => {
    expect(initials('Noé Martin')).toBe('NM');
    expect(initials('claire')).toBe('C');
  });
});
