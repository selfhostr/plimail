import { describe, expect, it } from 'vitest';
import { suggestRecipients } from './suggest.ts';
import { type Contact, emptyContact } from './vcard.ts';

const contact = (uid: string, fn: string, emails: [string, boolean?][], org = ''): Contact => ({
  ...emptyContact(uid),
  formattedName: fn,
  emails: emails.map(([value, pref = false]) => ({ value, types: [], pref })),
  organization: org ? { name: org, units: [] } : null,
});

const book = [
  contact('1', 'José Dupont', [['jose.dupont@acme.test'], ['jd@home.test', true]], 'Acme'),
  contact('2', 'Joanna Smith', [['joanna@x.test']]),
  contact('3', 'Bob Martin', [['bob@jo.test']]),
  contact('4', '', [['noname@x.test']]),
  contact('5', 'No address', []),
];

const emails = (q: string, opts?: Parameters<typeof suggestRecipients>[2]) =>
  suggestRecipients(book, q, opts).map((s) => s.email);

describe('suggestRecipients', () => {
  it('ignores case and accents, and matches the start of name words', () => {
    expect(emails('JOSE')).toEqual(['jose.dupont@acme.test', 'jd@home.test']);
    expect(emails('dup')).toEqual(['jd@home.test', 'jose.dupont@acme.test']);
  });

  it('requires every word typed to match', () => {
    expect(emails('jo smi')).toEqual(['joanna@x.test']);
    expect(emails('jo zzz')).toEqual([]);
  });

  it('matches the organization and parts of the address', () => {
    expect(emails('acme')).toContain('jose.dupont@acme.test');
    expect(emails('noname')).toEqual(['noname@x.test']);
  });

  it('ranks an address starting with the query before a name match', () => {
    expect(emails('jo')[0]).toBe('joanna@x.test');
    expect(emails('jo')).toContain('bob@jo.test');
  });

  it('returns one entry per address, without excluded ones, up to the limit', () => {
    const dup = [...book, contact('6', 'Joanna S.', [['JOANNA@x.test']])];
    expect(suggestRecipients(dup, 'joanna').length).toBe(1);
    expect(emails('jo', { exclude: ['Joanna@X.test'] })).not.toContain('joanna@x.test');
    expect(emails('jo', { limit: 2 })).toHaveLength(2);
  });

  it('suggests nothing for an empty query', () => {
    expect(emails('  ')).toEqual([]);
  });

  it('gives the display name and uid with the address', () => {
    expect(suggestRecipients(book, 'bob')).toEqual([{ name: 'Bob Martin', email: 'bob@jo.test', uid: '3' }]);
  });
});
