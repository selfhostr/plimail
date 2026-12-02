// Which folders the sidebar shows, in which order, under which name.
import type { Folder } from '../app/api.ts';
import { t } from '../strings.ts';

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'junk' | 'trash' | 'other';

const order: FolderRole[] = ['inbox', 'sent', 'drafts', 'archive', 'junk', 'trash', 'other'];

const bySpecialUse: Record<string, FolderRole> = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\archive': 'archive',
  '\\junk': 'junk',
  '\\trash': 'trash',
};

export function folderRole(folder: Pick<Folder, 'path' | 'special_use'>): FolderRole {
  if (folder.path.toUpperCase() === 'INBOX') return 'inbox';
  return bySpecialUse[(folder.special_use ?? '').toLowerCase()] ?? 'other';
}

export function folderLabel(folder: Pick<Folder, 'path' | 'name' | 'special_use'>): string {
  const role = folderRole(folder);
  return role === 'other' ? folder.name : t.folders[role];
}

/** Unread counts are shown where new mail lands, not on Sent, Drafts or Trash. */
export function folderCount(folder: Pick<Folder, 'path' | 'special_use' | 'unread_count'>): number | null {
  const role = folderRole(folder);
  if (role === 'sent' || role === 'drafts' || role === 'trash') return null;
  return folder.unread_count && folder.unread_count > 0 ? folder.unread_count : null;
}

/** Selectable folders, special ones first in a fixed order (one per role), then the others by path. */
export function sidebarFolders<F extends Pick<Folder, 'path' | 'special_use' | 'no_select'>>(list: F[]): F[] {
  const seen = new Set<FolderRole>();
  const specials: F[] = [];
  const others: F[] = [];
  for (const f of list) {
    if (f.no_select) continue;
    const role = folderRole(f);
    if (role === 'other' || seen.has(role)) others.push(f);
    else {
      seen.add(role);
      specials.push(f);
    }
  }
  specials.sort((a, b) => order.indexOf(folderRole(a)) - order.indexOf(folderRole(b)));
  others.sort((a, b) => a.path.localeCompare(b.path));
  return [...specials, ...others];
}
