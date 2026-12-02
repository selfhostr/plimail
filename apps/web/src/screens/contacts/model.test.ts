import { describe, expect, it } from 'vitest';
import { contacts } from '../../mocks/contactsFixtures.ts';
import { groupsOf, initials, letterOf, matches, sections } from './model.ts';
import type { Contact } from './routes.ts';

const all = contacts as Contact[];

describe('contacts model', () => {
  it('takes initials from the first and last word', () => {
    expect(initials('Sophie Martin')).toBe('SM');
    expect(initials('Mathieu')).toBe('M');
    expect(initials('Jean Pierre de la Tour')).toBe('JT');
    expect(initials('  ')).toBe('?');
  });

  it('files accented names under their plain letter and the rest under #', () => {
    expect(letterOf('Émilie')).toBe('E');
    expect(letterOf('+41 79')).toBe('#');
  });

  it('sorts into letter sections like the mockup', () => {
    expect(sections(all).map((s) => [s.letter, s.people.map((p) => p.formattedName)])).toEqual([
      ['L', ['Léa Dubois', 'Lucas Favre']],
      ['M', ['Marc Rochat', 'Mathieu']],
      ['S', ['Sarah Keller', 'Sophie Martin']],
    ]);
  });

  it('searches names, e-mails, phones ignoring spaces, organisation and groups', () => {
    const find = (q: string) => all.filter((c) => matches(c, q)).map((c) => c.formattedName);
    expect(find('lea')).toEqual(['Léa Dubois']);
    expect(find('SELFHOSTR')).toEqual(['Mathieu']);
    expect(find('79 123')).toEqual(['Sophie Martin']);
    expect(find('791234567')).toEqual(['Sophie Martin']);
    expect(find('atelier')).toEqual(['Sophie Martin']);
    expect(find('club')).toEqual(['Sophie Martin']);
    expect(find('')).toHaveLength(6);
    expect(find('zzz')).toEqual([]);
  });

  it('counts the groups of the cards and keeps empty local ones', () => {
    expect(groupsOf(all, ['Voisins'])).toEqual([
      { name: 'Amis', count: 2 },
      { name: 'Association', count: 1 },
      { name: 'Club de foot', count: 1 },
      { name: 'Famille', count: 1 },
      { name: 'selfhostr', count: 1 },
      { name: 'Voisins', count: 0 },
    ]);
  });
});
