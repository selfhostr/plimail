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

  it('writes only what changed, and keeps the name parts and the other addresses', () => {
    const f = formOf(base);
    expect(f.birthday).toBe('--03-14');
    const w = writeOf({ ...f, family: 'Lee-Roy', note: ' hi ' }, base);
    expect(w).toEqual({
      formattedName: 'Ann Lee-Roy',
      name: { given: 'Ann', family: 'Lee-Roy', additional: 'M', prefixes: 'Dr', suffixes: '' },
      note: 'hi',
    });
  });

  it('sends every address, the others unchanged, when one is edited', () => {
    const f = formOf(base);
    const w = writeOf({ ...f, address: { ...f.address, street: 'S9' } }, base);
    expect(Object.keys(w)).toEqual(['addresses']);
    expect(w.addresses?.map((a) => a.street)).toEqual(['S9', 'S2']);
    expect(w.addresses?.[0]?.region).toBe('R');
  });

  it('never sends back what the card holds in a form the screen cannot show', () => {
    // A photo that is a link (the detail has no data URI), a birthday as text (the detail has null), and a
    // formatted name that is not built from the name parts: an edit of the organization leaves them alone.
    const card: ContactDetail = {
      ...base,
      formattedName: 'Dr Ann M Lee',
      hasPhoto: true,
      photo: null,
      birthday: null,
      addresses: [],
    };
    const w = writeOf({ ...formOf(card), organization: 'Acme' }, card);
    expect(w).toEqual({ organization: 'Acme' });
    expect(writeOf(formOf(card), card)).toEqual({});
  });

  it('sets the photo only when the user picked or removed one', () => {
    const card: ContactDetail = { ...base, photo: 'data:image/png;base64,AAAA' };
    expect(writeOf(formOf(card), card)).toEqual({});
    expect(writeOf({ ...formOf(card), photo: null }, card)).toEqual({ photo: null });
    expect(writeOf({ ...formOf(base), photo: 'data:image/png;base64,BBBB' }, base)).toEqual({
      photo: 'data:image/png;base64,BBBB',
    });
  });

  it('keeps the labels of the values that stay', () => {
    const card: ContactDetail = {
      ...base,
      emails: [{ value: 'a@b.ch', types: ['internet', 'pref'], pref: true }],
    };
    const f = formOf(card);
    const w = writeOf({ ...f, emails: [...f.emails, { value: 'c@d.ch', type: 'home' }] }, card);
    expect(w.emails).toEqual([
      { value: 'a@b.ch', types: ['internet', 'pref'], pref: true },
      { value: 'c@d.ch', types: ['home'], pref: false },
    ]);
  });

  it('writes a whole card for a creation', () => {
    const w = writeOf({ ...emptyForm(), given: 'Zoe', emails: [{ value: 'z@z.ch', type: 'work' }] });
    expect(w).toMatchObject({
      formattedName: 'Zoe',
      emails: [{ value: 'z@z.ch', types: ['work'], pref: true }],
    });
  });
});
