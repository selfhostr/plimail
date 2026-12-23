import { describe, expect, it } from 'vitest';
import { postMark } from './postMark.ts';

describe('the mark of a post', () => {
  it('has none without a state or an emoji', () => {
    expect(postMark('Sauvegarde', null)).toEqual({ mark: null, title: 'Sauvegarde' });
    expect(postMark('Sauvegarde 🔴', undefined)).toEqual({ mark: null, title: 'Sauvegarde 🔴' });
  });

  it('takes the state of a webhook', () => {
    expect(postMark('Mise en ligne', 'ok')).toEqual({
      mark: { kind: 'dot', status: 'ok', fromEmoji: false },
      title: 'Mise en ligne',
    });
  });

  it('turns a coloured circle into a dot and leaves it out of the title', () => {
    expect(postMark('🔴 Disque plein', null)).toEqual({
      mark: { kind: 'dot', status: 'bad', fromEmoji: true, emoji: '🔴' },
      title: 'Disque plein',
    });
    expect(postMark('🟢Tout va bien', null).mark).toMatchObject({ status: 'ok' });
    expect(postMark('🟠 Lent', null).mark).toMatchObject({ status: 'warn' });
  });

  it('shows any other emoji itself, composed ones as one', () => {
    expect(postMark('🎉 Version 2', null)).toEqual({
      mark: { kind: 'emoji', emoji: '🎉' },
      title: 'Version 2',
    });
    expect(postMark('👨‍👩‍👧 Famille', null).mark).toEqual({ kind: 'emoji', emoji: '👨‍👩‍👧' });
    expect(postMark('🇨🇭 Suisse', null)).toEqual({ mark: { kind: 'emoji', emoji: '🇨🇭' }, title: 'Suisse' });
    expect(postMark('👍🏽 Ok', null).title).toBe('Ok');
  });

  it('the state of a webhook wins, and the emoji is still not repeated', () => {
    expect(postMark('🔴 Échec', 'warn')).toEqual({
      mark: { kind: 'dot', status: 'warn', fromEmoji: false },
      title: 'Échec',
    });
  });

  it('a digit or a hash is not an emoji', () => {
    expect(postMark('1 Premier', null)).toEqual({ mark: null, title: '1 Premier' });
    expect(postMark('#général', null)).toEqual({ mark: null, title: '#général' });
  });

  it('keeps a title made of an emoji only', () => {
    expect(postMark('🎉', null)).toEqual({ mark: null, title: '🎉' });
    expect(postMark('🔴', 'bad')).toEqual({
      mark: { kind: 'dot', status: 'bad', fromEmoji: false },
      title: '🔴',
    });
  });
});
