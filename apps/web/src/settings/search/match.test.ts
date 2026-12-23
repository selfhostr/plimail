import { describe, expect, it } from 'vitest';
import { near, type Searchable, score } from './match.ts';

const badge: Searchable = {
  name: 'Pastille sur l’icône de l’app',
  group: 'Pastilles',
  words: 'badge compteur non lus dock',
};

describe('finding a setting', () => {
  it('ignores accents, capitals and apostrophes', () => {
    expect(score('ICONE', badge)).not.toBeNull();
    expect(score("sur l'icône", badge)).not.toBeNull();
  });

  it('forgives one slip in a word of four letters, two in a long one', () => {
    for (const typed of ['bagde', 'badg', 'pastile', 'icnoe', 'comptuer'])
      expect(score(typed, badge), typed).not.toBeNull();
    expect(score('xyz', badge)).toBeNull();
    expect(near('ton', 'son', 0)).toBe(false);
    expect(score('ton', { name: 'Son', group: 'Sons', words: '' })).toBeNull();
  });

  it('needs every word', () => {
    expect(score('badge dock', badge)).not.toBeNull();
    expect(score('badge signature', badge)).toBeNull();
  });

  it('puts the name before the other words, and an exact word before a slip', () => {
    const at = (name: string, words = '') => score('son', { name, group: '', words }) ?? 99;
    expect(at('Sons')).toBeLessThan(at('Volume', 'son'));
    const slip = score('badge', { name: 'Bagage', group: '', words: '' }) ?? 99;
    expect(score('badge', badge) ?? 99).toBeLessThan(slip);
  });
});
