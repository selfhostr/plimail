import type { ChatBot } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { applyCompletion, completions, knownCommand, safeStatusUrl } from './botCommands.ts';

const bot = (over: Partial<ChatBot>): ChatBot => ({
  id: 'b1',
  name: 'djsnake',
  prefix: '!',
  commands: [
    { name: 'play', description: 'Play a track', usage: '<link or search>' },
    { name: 'pause', description: 'Pause' },
    { name: 'skip', description: 'Next track' },
  ],
  online: true,
  enabled: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const quiz = bot({
  id: 'b2',
  name: 'quizz',
  prefix: '??',
  commands: [{ name: 'quiz', description: 'Start' }],
});

describe('completions', () => {
  it('lists every command of a bot once its prefix is typed, then narrows by name', () => {
    expect(completions('!', 1, [bot({})]).map((c) => c.text)).toEqual(['!play', '!pause', '!skip']);
    expect(completions('!pa', 3, [bot({})]).map((c) => c.text)).toEqual(['!pause']);
    expect(completions('!PL', 3, [bot({})]).map((c) => c.text)).toEqual(['!play']);
  });
  it('offers the commands of a longer prefix while it is being typed', () => {
    expect(completions('?', 1, [bot({}), quiz]).map((c) => c.text)).toEqual(['??quiz']);
    expect(completions('??q', 3, [bot({}), quiz]).map((c) => c.text)).toEqual(['??quiz']);
  });
  it('offers nothing outside the first word, for a plain text, or from a disabled bot', () => {
    expect(completions('!play ', 6, [bot({})])).toEqual([]);
    expect(completions('!play x', 3, [bot({})]).map((c) => c.text)).toEqual(['!play']);
    expect(completions('hello', 5, [bot({})])).toEqual([]);
    expect(completions('', 0, [bot({})])).toEqual([]);
    expect(completions('!', 1, [bot({ enabled: false })])).toEqual([]);
    expect(completions('!zzz', 4, [bot({})])).toEqual([]);
  });
  it('completes the first word and keeps the arguments', () => {
    const [choice] = completions('!pl', 3, [bot({})]);
    expect(choice && applyCompletion('!pl', choice)).toEqual({ text: '!play ', caret: 6 });
    expect(choice && applyCompletion('!pl daft punk', choice)).toEqual({ text: '!play daft punk', caret: 6 });
  });
});

describe('knownCommand', () => {
  it('knows a known prefix followed by a known name, with or without arguments', () => {
    expect(knownCommand('!play daft punk', [bot({})])?.command.name).toBe('play');
    expect(knownCommand('  !skip', [bot({})])?.bot.name).toBe('djsnake');
    expect(knownCommand('??quiz', [bot({}), quiz])?.bot.name).toBe('quizz');
  });
  it('is nothing looser', () => {
    const bots = [bot({}), quiz];
    expect(knownCommand('!', bots)).toBeNull();
    expect(knownCommand('!unknown', bots)).toBeNull();
    expect(knownCommand('!playing now', bots)).toBeNull();
    expect(knownCommand('hello !play', bots)).toBeNull();
    expect(knownCommand('!Play', bots)).toBeNull();
    expect(knownCommand('?quiz', bots)).toBeNull();
    expect(knownCommand('!play', [bot({ enabled: false })])).toBeNull();
    expect(knownCommand('', bots)).toBeNull();
  });
});

describe('safeStatusUrl', () => {
  it('keeps https addresses only', () => {
    expect(safeStatusUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(safeStatusUrl('http://example.org')).toBeNull();
    expect(safeStatusUrl('javascript:alert(1)')).toBeNull();
    expect(safeStatusUrl('https://')).toBeNull();
    expect(safeStatusUrl(null)).toBeNull();
  });
});
