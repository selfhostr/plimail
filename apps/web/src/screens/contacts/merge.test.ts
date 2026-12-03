import { describe, expect, it } from 'vitest';
import { findDuplicates, mergePlan } from './merge.ts';
import type { Contact, ContactDetail } from './routes.ts';

const card = (id: string, emails: string[], bookId = 'b1'): Contact => ({
  id,
  bookId,
  uid: id,
  etag: `"${id}"`,
  formattedName: id,
  name: null,
  emails: emails.map((value) => ({ value, types: [], pref: false })),
  phones: [],
  organization: null,
  categories: [],
  hasPhoto: false,
});
const detail = (c: Contact, extra: Partial<ContactDetail> = {}): ContactDetail => ({
  ...c,
  photo: null,
  addresses: [],
  birthday: null,
  note: null,
  ...extra,
});

describe('findDuplicates', () => {
  it('groups cards that share an e-mail, without regard to case', () => {
    const sets = findDuplicates([card('a', ['X@y.ch']), card('b', ['x@y.ch']), card('c', ['z@y.ch'])]);
    expect(sets).toHaveLength(1);
    expect(sets[0]?.contacts.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('chains cards into one set and keeps books apart', () => {
    const sets = findDuplicates([
      card('a', ['1@y.ch']),
      card('b', ['1@y.ch', '2@y.ch']),
      card('c', ['2@y.ch']),
      card('d', ['1@y.ch'], 'b2'),
    ]);
    expect(sets.map((s) => s.contacts.map((c) => c.id))).toEqual([['a', 'b', 'c']]);
  });

  it('ignores a card twice with the same address', () => {
    expect(findDuplicates([card('a', ['1@y.ch', '1@y.ch'])])).toEqual([]);
  });
});

describe('mergePlan', () => {
  it('keeps the fullest card and unites the rest without repeats', () => {
    const a = detail(card('a', ['1@y.ch']), { note: 'A', categories: ['G1'] });
    const b = detail(card('b', ['1@y.ch', '2@y.ch']), {
      phones: [{ value: '079 1', types: [], pref: false }],
      categories: ['G1', 'G2'],
      organization: 'Org',
      note: 'B',
    });
    const plan = mergePlan([a, b]);
    expect(plan.keep.id).toBe('b');
    expect(plan.remove.map((r) => r.id)).toEqual(['a']);
    expect(plan.write.emails?.map((e) => e.value)).toEqual(['1@y.ch', '2@y.ch']);
    expect(plan.write.categories).toEqual(['G1', 'G2']);
    expect(plan.write.organization).toBe('Org');
    expect(plan.write.note).toBe('B\n\nA');
  });
});
