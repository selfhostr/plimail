import { describe, expect, it } from 'vitest';
import { type FolderEntry, isTopLevel, parseFolderMappings, resolveFolderRoles } from './roles.ts';

const f = (
  path: string,
  specialUse: string | null = null,
  extra: Partial<FolderEntry> = {},
): FolderEntry => ({
  path,
  name: path.split('/').at(-1) as string,
  delimiter: '/',
  specialUse,
  noSelect: false,
  ...extra,
});

describe('resolveFolderRoles', () => {
  it('uses special-use flags first', () => {
    const roles = resolveFolderRoles([
      f('INBOX'),
      f('Corbeille', '\\Trash'),
      f('Trash'),
      f('Envoyés', '\\Sent'),
      f('Brouillons', '\\Drafts'),
      f('Indésirables', '\\Junk'),
      f('Spam'),
      f('Archives', '\\Archive'),
    ]);
    expect(roles).toEqual({
      trash: 'Corbeille',
      sent: 'Envoyés',
      drafts: 'Brouillons',
      spam: 'Indésirables',
      archive: 'Archives',
    });
  });

  it('matches Trash and Drafts by name only at the top level', () => {
    expect(resolveFolderRoles([f('Clients/Drafts'), f('Projects/Trash'), f('Blog drafts')])).toMatchObject({
      trash: null,
      drafts: null,
    });
    const inboxChild = {
      path: 'INBOX.Drafts',
      name: 'Drafts',
      delimiter: '.',
      specialUse: null,
      noSelect: false,
    };
    expect(resolveFolderRoles([inboxChild, f('Deleted Items')])).toMatchObject({
      drafts: 'INBOX.Drafts',
      trash: 'Deleted Items',
    });
  });

  it('never infers Sent from a name', () => {
    expect(resolveFolderRoles([f('Sent')]).sent).toBeNull();
  });

  it('finds spam by name anywhere and archive by name before All Mail', () => {
    expect(resolveFolderRoles([f('Posta indesiderata')]).spam).toBe('Posta indesiderata');
    expect(resolveFolderRoles([f('[Gmail]/All Mail', '\\All'), f('Old/archive 2020')]).archive).toBe(
      'Old/archive 2020',
    );
    expect(resolveFolderRoles([f('[Gmail]/All Mail', '\\All')]).archive).toBe('[Gmail]/All Mail');
  });

  it('a mapping wins only when it names a selectable folder', () => {
    const folders = [f('Trash', '\\Trash'), f('Bin'), f('Ghost', null, { noSelect: true })];
    expect(resolveFolderRoles(folders, { trash: 'Bin' }).trash).toBe('Bin');
    expect(resolveFolderRoles(folders, { trash: 'Ghost' }).trash).toBe('Trash');
    expect(resolveFolderRoles(folders, { trash: 'Missing' }).trash).toBe('Trash');
  });

  it('ignores non-selectable folders', () => {
    expect(resolveFolderRoles([f('Trash', '\\Trash', { noSelect: true })]).trash).toBeNull();
  });
});

describe('isTopLevel', () => {
  it('accepts a root folder and a direct child of INBOX', () => {
    expect(isTopLevel({ path: 'Drafts', name: 'Drafts', delimiter: '/' })).toBe(true);
    expect(isTopLevel({ path: 'INBOX/Drafts', name: 'Drafts', delimiter: '/' })).toBe(true);
    expect(isTopLevel({ path: 'A/Drafts', name: 'Drafts', delimiter: '/' })).toBe(false);
  });
});

describe('parseFolderMappings', () => {
  it('keeps only known roles with a path', () => {
    expect(parseFolderMappings({ trash: 'Bin', sent: '', other: 'x', spam: 3 })).toEqual({ trash: 'Bin' });
    expect(parseFolderMappings(null)).toEqual({});
    expect(parseFolderMappings(['Bin'])).toEqual({});
  });
});
