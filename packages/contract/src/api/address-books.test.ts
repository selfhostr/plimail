import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AddressBook,
  addressBooksRoutes,
  CarddavAccount,
  RemoteContact,
  RemoteContactDetail,
  RemoteContactInput,
} from './address-books.ts';
import {
  TaskInputBody,
  TaskItem,
  TaskListCreateBody,
  TaskListInfo,
  TaskListRenameBody,
  tasksRoutes,
} from './tasks.ts';

const anchorsOf = (file: string) =>
  new Set(
    readFileSync(new URL(`../../../../specs/api/${file}`, import.meta.url), 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('## '))
      .map((l) =>
        l
          .slice(3)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9 _-]/g, '')
          .replace(/ /g, '-'),
      ),
  );

const ID = '6b1f0c2e-3d4a-4e5f-8a9b-0c1d2e3f4a5b';

describe.each([
  ['address-books.md', addressBooksRoutes],
  ['tasks.md', tasksRoutes],
] as const)('%s routes', (file, routes) => {
  const anchors = anchorsOf(file);
  it('have unique ids and a spec anchor each', () => {
    expect(new Set(routes.map((r) => r.id)).size).toBe(routes.length);
    for (const r of routes) {
      const [path, anchor] = r.spec.split('#');
      expect(path).toBe(`specs/api/${file}`);
      expect(anchors.has(anchor as string), r.id).toBe(true);
    }
  });
});

describe('address book shapes', () => {
  const contact = {
    id: ID,
    bookId: ID,
    uid: 'ann-1',
    etag: '"v1"',
    formattedName: 'Ann Lee',
    name: { family: 'Lee', given: 'Ann', additional: '', prefixes: '', suffixes: '' },
    emails: [{ value: 'ann@work.test', types: ['work'], pref: true }],
    phones: [{ value: '+41 79 000 00 00', types: ['cell'], pref: false }],
    organization: 'Acme',
    categories: ['Friends'],
    hasPhoto: true,
  };

  it('parse realistic answers', () => {
    expect(
      CarddavAccount.safeParse({
        id: ID,
        name: 'dav.example.org',
        serverUrl: 'https://dav.example.org/',
        username: 'ann',
        lastSyncAt: null,
        lastError: null,
        bookCount: 1,
        contactCount: 3,
      }).success,
    ).toBe(true);
    expect(
      AddressBook.safeParse({
        id: ID,
        accountId: ID,
        accountName: 'Home',
        name: 'Contacts',
        description: null,
        readOnly: false,
        contactCount: 3,
        lastError: null,
      }).success,
    ).toBe(true);
    expect(RemoteContact.safeParse(contact).success).toBe(true);
    expect(
      RemoteContactDetail.safeParse({
        ...contact,
        photo: 'data:image/png;base64,AAAA',
        addresses: [
          {
            street: 'Rue du Lac 1',
            city: 'Lausanne',
            region: 'VD',
            postalCode: '1007',
            country: 'CH',
            types: ['home'],
          },
        ],
        birthday: '--02-03',
        note: null,
      }).success,
    ).toBe(true);
    const imp = addressBooksRoutes.find((r) => r.id === 'addressBooks.importContacts');
    expect(imp?.responses[200]?.safeParse({ imported: 12, skipped: 3, failed: 0 }).success).toBe(true);
  });

  it('bounds a new task list', () => {
    expect(TaskListCreateBody.safeParse({ name: 'Errands', color: '#3366ff', accountId: ID }).success).toBe(
      true,
    );
    expect(TaskListCreateBody.parse({ name: '  Errands ' })).toEqual({ name: 'Errands' });
    for (const bad of [
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(101) },
      { name: 'a\u0007' },
      { name: 'x', color: 'red' },
      { name: 'x', accountId: 'nope' },
    ]) {
      expect(TaskListCreateBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('bounds what a write sends', () => {
    expect(
      RemoteContactInput.safeParse({ emails: [{ value: 'a@b.c', types: ['Work'] }] }).data?.emails?.[0]
        ?.types,
    ).toEqual(['work']);
    expect(RemoteContactInput.safeParse({ emails: [{ value: '' }] }).success).toBe(false);
    expect(RemoteContactInput.safeParse({ emails: Array(51).fill({ value: 'a@b.c' }) }).success).toBe(false);
    for (const birthday of ['1980-02-03', '--02-03', '', null]) {
      expect(RemoteContactInput.safeParse({ birthday }).success, String(birthday)).toBe(true);
    }
    for (const birthday of ['1980-2-3', '---02-03', '1980-13-01', '02-03']) {
      expect(RemoteContactInput.safeParse({ birthday }).success, birthday).toBe(false);
    }
    expect(RemoteContactInput.safeParse({ note: 'a\r\nb' }).data?.note).toBe('a\nb');
    expect(RemoteContactInput.safeParse({ addresses: [{ city: 'Bern\rX' }] }).success).toBe(false);
  });

  it('refuses control characters in what a write sets', () => {
    for (const bad of [
      { formattedName: 'Ann\rEMAIL:x@y.z' },
      { name: { family: 'L\u0000' } },
      { emails: [{ value: 'a@b.c\nX' }] },
      { phones: [{ value: '1\t2' }] },
      { organization: 'A\u007f' },
      { categories: ['a\rb'] },
    ]) {
      expect(RemoteContactInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(RemoteContactInput.safeParse({ formattedName: 'José Núñez' }).success).toBe(true);
  });
});

describe('task shapes', () => {
  it('parse realistic answers', () => {
    expect(
      TaskListInfo.safeParse({
        id: 'x',
        accountId: ID,
        accountName: 'Cal',
        name: 'Tasks',
        color: null,
        readOnly: false,
      }).success,
    ).toBe(true);
    expect(
      TaskItem.safeParse({
        id: 'x',
        listId: 'y',
        etag: '"v3"',
        uid: 'a1b2',
        summary: 'Call the garage',
        description: null,
        start: null,
        due: { value: '2026-12-05', dateOnly: true, tzid: null },
        status: 'NEEDS-ACTION',
        completed: null,
        priority: 1,
        categories: ['car'],
        parentUid: null,
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH',
        messageId: 'abc@example.org',
        reminderMinutes: 15,
        sortOrder: 2048,
      }).success,
    ).toBe(true);
  });

  it('bounds the repeat, the reminder and the order a write sets', () => {
    expect(TaskInputBody.safeParse({ rrule: 'FREQ=DAILY', reminderMinutes: 0, sortOrder: -5 }).success).toBe(
      true,
    );
    expect(TaskInputBody.safeParse({ rrule: null, reminderMinutes: null, sortOrder: null }).success).toBe(
      true,
    );
    for (const bad of [
      { rrule: 'FREQ=DAILY\r\nATTACH:x' },
      { rrule: 'x'.repeat(501) },
      { reminderMinutes: -1 },
      { reminderMinutes: 525_601 },
      { reminderMinutes: 1.5 },
      { sortOrder: 0.5 },
    ]) {
      expect(TaskInputBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('bounds a rename', () => {
    expect(TaskListRenameBody.parse({ name: ' Home ' })).toEqual({ name: 'Home' });
    expect(TaskListRenameBody.safeParse({ name: 'Home', color: null }).success).toBe(true);
    for (const bad of [{}, { name: '' }, { name: 'a\u0007' }, { name: 'x', color: 'blue' }]) {
      expect(TaskListRenameBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('bounds what a write sends', () => {
    expect(TaskInputBody.safeParse({ due: { value: '2026-12-05', dateOnly: true } }).success).toBe(true);
    expect(TaskInputBody.safeParse({ due: { value: 'tomorrow', dateOnly: true } }).success).toBe(false);
    expect(TaskInputBody.safeParse({ priority: 0 }).success).toBe(false);
    expect(TaskInputBody.safeParse({ summary: '  ' }).success).toBe(false);
  });

  it('refuses control characters, keeps LF in the description and turns CRLF into it', () => {
    for (const bad of [
      { summary: 'Hi\rATTACH:x' },
      { summary: 'x\ny' },
      { categories: ['a\u0000'] },
      { parentUid: 'p\rq' },
      { messageId: 'm\nX' },
      { description: 'a\rb' },
      { description: 'a\u0000b' },
      { due: { value: '2026-12-05', dateOnly: true, tzid: 'Europe/\rZurich' } },
    ]) {
      expect(TaskInputBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(TaskInputBody.safeParse({ description: 'a\r\nb\nc\td' }).success).toBe(false);
    expect(TaskInputBody.safeParse({ description: 'a\r\nb\nc' }).data?.description).toBe('a\nb\nc');
  });
});
