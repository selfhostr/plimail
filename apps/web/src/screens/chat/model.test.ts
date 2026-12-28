import type { ChatMessage } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import {
  filesOf,
  fitsLimit,
  formatWho,
  groupMessages,
  initials,
  insertAt,
  insertMention,
  isBotMessage,
  mentionAt,
  plainText,
  reactionWho,
  repliedTo,
  seenUpTo,
  shownAsOriginal,
  snippet,
  splitMentions,
  textParts,
} from './model.ts';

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
  attachments: [],
  reactions: [],
  gifs: [],
  ...extra,
});

describe('bot messages', () => {
  const bot = (id: string, at: string, extra: Partial<ChatMessage> = {}) =>
    msg(id, at, 'djsnake', { authorId: null, botId: 'b1', ...extra });

  it('knows a bot message by its botId, or by having no author in the bot channel only', () => {
    expect(isBotMessage(bot('1', '2026-12-16T09:00:00+01:00'))).toBe(true);
    const gone = msg('2', '2026-12-16T09:00:00+01:00', 'old', { authorId: null, botId: null });
    expect(isBotMessage(gone)).toBe(false);
    expect(isBotMessage(gone, true)).toBe(true);
    expect(
      isBotMessage(msg('3', '2026-12-16T09:00:00+01:00', 'hook', { authorId: null, webhook: true }), true),
    ).toBe(false);
  });

  it('groups a bot apart from a person of the same name', () => {
    const days = groupMessages([
      bot('1', '2026-12-16T09:00:00+01:00'),
      bot('2', '2026-12-16T09:01:00+01:00'),
      msg('3', '2026-12-16T09:02:00+01:00', 'djsnake'),
    ]);
    expect(days[0]?.groups.map((g) => [g.bot, g.messages.length])).toEqual([
      [true, 2],
      [false, 1],
    ]);
  });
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

describe('snippet', () => {
  it('cuts around the first hit and marks it, whatever its case', () => {
    const text = `${'a'.repeat(80)} Le Planning de la semaine ${'b'.repeat(80)}`;
    const s = snippet(text, 'planning', 10);
    expect(s.hit).toBe('Planning');
    expect(s.before.startsWith('…')).toBe(true);
    expect(s.after.endsWith('…')).toBe(true);
    expect(s.before.length).toBeLessThanOrEqual(11);
  });

  it('keeps a short text whole and finds nothing to mark when the hit is elsewhere (a file name)', () => {
    expect(snippet('Bonjour tout le monde', 'tout')).toEqual({
      before: 'Bonjour ',
      hit: 'tout',
      after: ' le monde',
    });
    expect(snippet('plan.pdf', 'zzz')).toEqual({ before: '', hit: '', after: 'plan.pdf' });
  });
});

describe('plainText', () => {
  it('takes the GIF links out of a text and leaves the words', () => {
    expect(plainText('Bravo ! https://x/a.gif', ['https://x/a.gif'])).toBe('Bravo !');
    expect(plainText('https://x/a.gif', ['https://x/a.gif'])).toBe('');
  });
});

describe('files', () => {
  it('knows whether a file fits the largest the server takes, and takes any while that is not known', () => {
    expect(fitsLimit(10, 10)).toBe(true);
    expect(fitsLimit(11, 10)).toBe(false);
    expect(fitsLimit(10_000_000_000, 0)).toBe(true);
  });

  it('leaves out what a drop carries that is not a file (a folder has no size and no type)', () => {
    const file = new File(['a'], 'a.txt', { type: 'text/plain' });
    const folder = new File([], 'dossier', { type: '' });
    expect(filesOf([file, folder])).toEqual([file]);
  });
});

describe('insertAt', () => {
  it('puts text at the caret and moves the caret after it', () => {
    expect(insertAt('Salut !', 5, '😂')).toEqual({ text: 'Salut😂 !', caret: 7 });
    expect(insertAt('abc', 99, 'x')).toEqual({ text: 'abcx', caret: 4 });
  });
});

describe('what a message answers', () => {
  const at = '2026-12-16T09:00:00+01:00';
  const theo = { id: 'u-theo', username: 'theo', displayName: 'Théo' };
  const first = msg('1', at, 'Théo', { authorId: theo.id, text: 'Pause café ?\nà 15 h' });
  const old = msg('3', at, 'Claire', { text: '> Théo: Pause café ?\n\nOui !' });

  it('is what the server says, and nothing once the reply is deleted', () => {
    const replyTo = { ...shownAsOriginal(first), id: '1', seq: '1', excerpt: 'dit par le serveur' };
    const m = msg('2', at, 'Claire', { replyTo });
    expect(repliedTo(m, [first, m], [])).toBe(replyTo);
    expect(repliedTo({ ...m, deletedAt: at }, [first, m], [])).toBeNull();
    expect(repliedTo(msg('2', at, 'Claire'), [first], [])).toBeNull();
  });

  it('is found from an old quote: the last such message before it, or the words alone', () => {
    const again = { ...first, id: 'b', seq: '2' };
    const later = { ...first, id: 'c', seq: '4' };
    expect(repliedTo(old, [first, again, old, later], [])).toMatchObject({
      seq: '2',
      authorId: theo.id,
      excerpt: 'Pause café ? à 15 h',
    });
    expect(repliedTo(old, [old, later], [theo])).toEqual({
      seq: null,
      authorId: theo.id,
      authorName: 'Théo',
      botId: null,
      excerpt: 'Pause café ?',
      attachment: null,
      deleted: false,
    });
    // A webhook writes what it wants, `>` included.
    expect(repliedTo({ ...old, webhook: true }, [first], [])).toBeNull();
  });

  it('says what stands for the text of an original that has none, and never a deleted text', () => {
    const file = (voice: unknown) => [{ id: 'a', voice }] as unknown as ChatMessage['attachments'];
    const bare = { ...first, text: '' };
    expect(shownAsOriginal({ ...bare, attachments: file(null) })).toMatchObject({
      excerpt: '',
      attachment: 'file',
    });
    expect(shownAsOriginal({ ...bare, attachments: file({ durationMs: 1 }) }).attachment).toBe('voice');
    expect(
      shownAsOriginal({ ...bare, text: 'https://g/x.gif', gifs: [{ url: 'https://g/x.gif', src: '' }] })
        .excerpt,
    ).toBe('GIF');
    expect(shownAsOriginal({ ...first, deletedAt: at })).toMatchObject({ excerpt: '', deleted: true });
  });

  it('starts a group of its own, whose photo the line leads to', () => {
    const mine = msg('2', at, 'Claire', { authorId: 'Claire' });
    const groups = groupMessages([mine, { ...old, authorId: 'Claire' }, msg('4', at, 'Claire')])[0]?.groups;
    expect(groups?.map((g) => g.messages.map((m) => m.id))).toEqual([['2'], ['3', '4']]);
  });
});

describe('who reacted', () => {
  const users = (...names: string[]) => names.map((name) => ({ userId: `u-${name}`, name }));
  const labels = { you: 'vous', others: (n: number) => `${n} autre${n > 1 ? 's' : ''}` };

  it('names the others, then the caller, as « vous »', () => {
    const who = reactionWho(
      { emoji: '👍', count: 3, me: true, users: users('Claire', 'Julien', 'me') },
      'u-me',
    );
    expect(who).toEqual({ names: ['Claire', 'Julien'], me: true, others: 0 });
    expect(formatWho(who as NonNullable<typeof who>, labels, 'fr')).toBe('Claire, Julien et vous');
  });

  it('counts the members the server did not name', () => {
    // 12 reacted, the caller among them but beyond the first ten named.
    const named = users('A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J');
    const who = reactionWho({ emoji: '👍', count: 12, me: true, users: named }, 'u-me');
    expect(who?.others).toBe(1);
    expect(formatWho(who as NonNullable<typeof who>, labels, 'fr')).toBe(
      'A, B, C, D, E, F, G, H, I, J, vous et 1 autre',
    );
    const nobody = reactionWho({ emoji: '👍', count: 13, me: false, users: named }, 'u-me');
    expect(nobody?.others).toBe(3);
  });

  it('starts with a capital when the caller is alone', () => {
    const who = reactionWho({ emoji: '🎉', count: 1, me: true, users: users('me') }, 'u-me');
    expect(formatWho(who as NonNullable<typeof who>, labels, 'fr')).toBe('Vous');
  });

  it('follows the language of the list', () => {
    const who = reactionWho({ emoji: '👍', count: 2, me: false, users: users('Claire', 'Julien') }, 'u-me');
    expect(formatWho(who as NonNullable<typeof who>, labels, 'en')).toBe('Claire and Julien');
    expect(formatWho(who as NonNullable<typeof who>, labels, 'de')).toBe('Claire und Julien');
  });

  it('gives nothing when the server named nobody (an older one)', () => {
    expect(reactionWho({ emoji: '👍', count: 2, me: false }, 'u-me')).toBeNull();
  });
});

describe('textParts', () => {
  it('makes links of the addresses and mentions of the rest, an @ in an address being neither', () => {
    expect(textParts('@ann vois https://a.ch/@ann, merci', ['ann'], 'ann')).toEqual([
      { text: '@ann', mention: { username: 'ann', self: true } },
      { text: ' vois ' },
      { text: 'https://a.ch/@ann', href: 'https://a.ch/@ann' },
      { text: ', merci' },
    ]);
    expect(textParts('@ann http://b.ch', ['ann'], 'ann', false)).toEqual([
      { text: '@ann ' },
      { text: 'http://b.ch', href: 'http://b.ch/' },
    ]);
    expect(textParts('`https://a.ch` javascript:alert(1)', [])).toEqual([
      { text: '`https://a.ch` javascript:alert(1)' },
    ]);
  });
});

describe('seenUpTo', () => {
  const at = '2026-12-17T09:00:00.000Z';
  const post = msg('10', at, 'lea');
  const reply = msg('11', at, 'theo', { parentId: '10' });
  const other = msg('12', at, 'theo');
  const later = msg('13', at, 'theo', { parentId: '10' });
  const mine = msg('12', at, 'me');
  it('stops before the first message of another post', () => {
    expect(seenUpTo([post, reply, other, later], '10', 'me', '10')).toBe('11');
    expect(seenUpTo([post, other, later], '10', 'me', '10')).toBeNull();
  });
  it('passes over what is not unread: the own messages and the deleted ones', () => {
    expect(seenUpTo([post, reply, mine, later], '10', 'me', '10')).toBe('13');
    expect(seenUpTo([post, { ...other, deletedAt: at }, later], '10', 'me', '10')).toBe('13');
  });
  it('says nothing when everything is read', () => {
    expect(seenUpTo([post, reply], '11', 'me', '10')).toBeNull();
  });
});
