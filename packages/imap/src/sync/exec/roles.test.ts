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

  it('finds Trash, Drafts and Sent by their localized names, accents and case folded', () => {
    const names: Array<[string, 'trash' | 'drafts' | 'sent']> = [
      ['Corbeille', 'trash'],
      ['Papierkorb', 'trash'],
      ['Gelöschte Elemente', 'trash'],
      ['Deleted Items', 'trash'],
      ['Brouillons', 'drafts'],
      ['ENTWÜRFE', 'drafts'],
      ['Envoyés', 'sent'],
      ['Envoye\u0301s', 'sent'],
      ['Gesendet', 'sent'],
      ['Sent Items', 'sent'],
      ['Posta inviata', 'sent'],
    ];
    for (const [name, role] of names) {
      expect(resolveFolderRoles([f('INBOX'), f(name)])[role], name).toBe(name);
    }
  });

  it('does not take a user folder for a system one', () => {
    const roles = resolveFolderRoles([
      f('Sent to clients'),
      f('Trash talk'),
      f('Clients/Envoyés'),
      f('Archive/Sent'),
      f('Mes brouillons'),
    ]);
    expect(roles).toMatchObject({ sent: null, trash: null, drafts: null });
  });

  it('finds the Gmail system folders under [Gmail] or [Google Mail] by name, when no flag says so', () => {
    const entry = (path: string): FolderEntry => ({
      path,
      name: path.split('/').at(-1) as string,
      delimiter: '/',
      specialUse: null,
      noSelect: false,
    });
    expect(
      resolveFolderRoles([entry('[Gmail]/Sent Mail'), entry('[Gmail]/Trash'), entry('[Gmail]/Drafts')]),
    ).toMatchObject({ sent: '[Gmail]/Sent Mail', trash: '[Gmail]/Trash', drafts: '[Gmail]/Drafts' });
    expect(resolveFolderRoles([entry('[Google Mail]/Bin')]).trash).toBe('[Google Mail]/Bin');
    expect(resolveFolderRoles([entry('[Other]/Trash'), entry('Work/[Gmail]/Trash')]).trash).toBeNull();
  });

  it('guesses nothing between two folders that both look like Trash', () => {
    expect(resolveFolderRoles([f('Trash'), f('Corbeille')]).trash).toBeNull();
    expect(resolveFolderRoles([f('Trash'), f('Corbeille')], { trash: 'Corbeille' }).trash).toBe('Corbeille');
    expect(resolveFolderRoles([f('Trash'), f('Corbeille', '\\Trash')]).trash).toBe('Corbeille');
  });

  it('keeps folders that differ only by case apart and ignores a non-existent one', () => {
    const roles = resolveFolderRoles([
      f('Drafts', '\\Drafts'),
      f('drafts'),
      f('Trash', null, { noSelect: true }),
    ]);
    expect(roles).toMatchObject({ drafts: 'Drafts', trash: null });
  });

  it('works on a server with no delimiter', () => {
    const flat = (path: string, specialUse: string | null = null): FolderEntry => ({
      path,
      name: path,
      delimiter: null,
      specialUse,
      noSelect: false,
    });
    expect(resolveFolderRoles([flat('INBOX'), flat('Sent Items'), flat('Trash')])).toMatchObject({
      sent: 'Sent Items',
      trash: 'Trash',
    });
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
    expect(isTopLevel({ path: 'INBOX.Drafts', name: 'Drafts', delimiter: '.' })).toBe(true);
    expect(isTopLevel({ path: 'INBOX.Clients.Drafts', name: 'Drafts', delimiter: '.' })).toBe(false);
    expect(isTopLevel({ path: '[Gmail]/Drafts', name: 'Drafts', delimiter: '/' })).toBe(true);
    expect(isTopLevel({ path: 'A.[Gmail]/Drafts', name: 'Drafts', delimiter: '/' })).toBe(false);
    expect(isTopLevel({ path: 'X/Drafts', name: 'Drafts', delimiter: null })).toBe(false);
  });
});

describe('parseFolderMappings', () => {
  it('keeps only known roles with a path', () => {
    expect(parseFolderMappings({ trash: 'Bin', sent: '', other: 'x', spam: 3 })).toEqual({ trash: 'Bin' });
    expect(parseFolderMappings(null)).toEqual({});
    expect(parseFolderMappings(['Bin'])).toEqual({});
  });
});
