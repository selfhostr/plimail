import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Contact, ContactDetail, ContactInput, ContactListItem, contactsRoutes } from './contacts.ts';

const specText = readFileSync(new URL('../../../../specs/api/contacts.md', import.meta.url), 'utf8');
const anchors = new Set(
  [...specText.matchAll(/^## (\S+)$/gm)].map((m) =>
    (m[1] as string).toLowerCase().replace(/[^a-z0-9_-]/g, ''),
  ),
);

const row = {
  id: '5b0b8f0e-1111-4222-8333-444455556666',
  uid: '7c0b8f0e-1111-4222-8333-444455556666',
  display_name: 'Ann Lee',
  first_name: 'Ann',
  last_name: 'Lee',
  primary_email: 'ann@example.org',
  emails: [{ value: 'ann@example.org', type: 'work', primary: true }],
  phones: [{ value: '+41791234567', type: 'mobile' }],
  organization: 'Acme',
  notes: null,
  is_auto: false,
  send_count: 3,
  last_sent: '2026-02-01T10:00:00.000Z',
  etag: 'd41d8cd98f00b204e9800998ecf8427e',
  created_at: '2026-01-01T10:00:00.000Z',
  updated_at: '2026-02-01T10:00:00.000Z',
};

describe('contacts contract', () => {
  it('has unique route ids', () => {
    const ids = contactsRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing spec anchor', () => {
    for (const r of contactsRoutes) {
      const [file, anchor] = r.spec.split('#');
      expect(file).toBe('specs/api/contacts.md');
      expect(anchors.has(anchor as string), r.id).toBe(true);
    }
  });

  it('accepts list, detail and create rows', () => {
    expect(ContactListItem.safeParse({ ...row, has_contact_photo: false }).success).toBe(true);
    expect(
      ContactDetail.safeParse({ ...row, photo_data: null, vcard: 'BEGIN:VCARD\r\nEND:VCARD' }).success,
    ).toBe(true);
    expect(Contact.safeParse(row).success).toBe(true);
    expect(ContactListItem.safeParse(row).success).toBe(false);
  });

  it('accepts the bodies the contacts page sends', () => {
    expect(
      ContactInput.safeParse({
        displayName: 'Ann Lee',
        emails: [{ value: 'ann@example.org', type: 'other', primary: false }],
        phones: [{ value: '+41791234567', type: 'mobile' }],
        organization: '',
        notes: '',
      }).success,
    ).toBe(true);
    expect(ContactInput.safeParse({ emails: 'ann@example.org' }).success).toBe(false);
  });

  it('answers create with 201 and a conflict with 409', () => {
    const create = contactsRoutes.find((r) => r.id === 'contacts.create');
    expect(create?.responses[201]?.safeParse(row).success).toBe(true);
    expect(
      create?.responses[409]?.safeParse({ error: 'A contact with that email already exists' }).success,
    ).toBe(true);
  });

  it('answers a missing photo with 404 and no body at all', () => {
    const photo = contactsRoutes.find((r) => r.id === 'contacts.photo');
    expect(photo?.responses[404]?.safeParse(undefined).success).toBe(true);
    expect(photo?.responses[404]?.safeParse(null).success).toBe(false);
    expect(photo?.responses[200]?.safeParse(new Uint8Array([255, 216])).success).toBe(true);
  });
});
