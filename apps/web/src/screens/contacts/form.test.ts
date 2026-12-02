import { describe, expect, it } from 'vitest';
import { emptyForm, formOf, isSavable, writeOf } from './form.ts';
import type { ContactDetail } from './routes.ts';

const base: ContactDetail = {
  id: '1',
  bookId: 'b',
  uid: 'u',
  etag: '"e"',
  formattedName: 'Ann Lee',
  name: { given: 'Ann', family: 'Lee', additional: 'M', prefixes: 'Dr', suffixes: '' },
  emails: [{ value: 'a@b.ch', types: ['WORK'], pref: true }],
  phones: [],
  organization: null,
  categories: ['G'],
  hasPhoto: false,
  photo: null,
  addresses: [
    { street: 'S1', city: 'C1', region: 'R', postalCode: '1', country: 'CH', types: ['work'] },
    { street: 'S2', city: 'C2', region: '', postalCode: '2', country: 'CH', types: [] },
  ],
  birthday: '--03-14',
  note: null,
};

describe('form', () => {
  it('needs a name, a company or an e-mail', () => {
    expect(isSavable(emptyForm())).toBe(false);
    expect(isSavable({ ...emptyForm(), organization: 'X' })).toBe(true);
  });

  it('writes the name parts the form shows and keeps the others, and the extra addresses', () => {
    const f = formOf(base);
    expect(f.birthday).toBe('--03-14');
    const w = writeOf({ ...f, family: 'Lee-Roy', note: ' hi ' }, base);
    expect(w.formattedName).toBe('Ann Lee-Roy');
    expect(w.name).toEqual({
      given: 'Ann',
      family: 'Lee-Roy',
      additional: 'M',
      prefixes: 'Dr',
      suffixes: '',
    });
    expect(w.addresses?.map((a) => a.street)).toEqual(['S1', 'S2']);
    expect(w.emails).toEqual([{ value: 'a@b.ch', types: ['work'], pref: true }]);
    expect(w.note).toBe('hi');
    expect(w.birthday).toBe('--03-14');
  });
});
