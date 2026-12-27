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

/** The folder Plimail files advertising in: named Promotions at the top of the account (under INBOX on some servers). */
export function isPromotionsFolder(folder: Pick<Folder, 'path' | 'special_use'>): boolean {
  return /^(INBOX[./])?Promotions$/.test(folder.path) && folderRole(folder) === 'other';
}

export function folderLabel(folder: Pick<Folder, 'path' | 'name' | 'special_use'>): string {
  const role = folderRole(folder);
  if (isPromotionsFolder(folder)) return t.promotions.nav;
  return role === 'other' ? folder.name : t.folders[role];
}

/** Unread counts are shown where new mail lands, not on Sent, Drafts or Trash. */
export function folderCount(folder: Pick<Folder, 'path' | 'special_use' | 'unread_count'>): number | null {
  const role = folderRole(folder);
  if (role === 'sent' || role === 'drafts' || role === 'trash') return null;
  return folder.unread_count && folder.unread_count > 0 ? folder.unread_count : null;
}

/** Set when the folder's count is the server's last one but no longer fresh: it is drawn as unconfirmed. */
export function folderCountUnconfirmed(folder: Pick<Folder, 'counts_stale'>): string | undefined {
  return folder.counts_stale ? t.countUnconfirmed : undefined;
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
  // Promotions sits just under the inbox, as a part of it.
  const promotions = others.filter((f) => isPromotionsFolder(f) && f.path === 'Promotions');
  const after = specials[0] && folderRole(specials[0]) === 'inbox' ? 1 : 0;
  specials.splice(after, 0, ...promotions);
  return [...specials, ...others.filter((f) => !promotions.includes(f))];
}

export type TreeRow<F> = {
  folder: F;
  depth: number;
  /** Has at least one row below it. */
  expandable: boolean;
  /** The path of the row it sits under, null at the top level: the rows that share it are its siblings. */
  parent: string | null;
};

type TreeFolder = Pick<Folder, 'path' | 'special_use' | 'no_select' | 'delimiter'>;

/** The path of the nearest ancestor of `path` that is in `known`, cut at the folder's own delimiter. */
function nearestParent(path: string, delimiter: string | null, known: Set<string>): string | null {
  if (!delimiter) return null;
  let rest = path;
  for (let at = rest.lastIndexOf(delimiter); at > 0; at = rest.lastIndexOf(delimiter)) {
    rest = rest.slice(0, at);
    if (known.has(rest)) return rest;
  }
  return null;
}

/**
 * The sidebar as a tree: special folders stay at the top level in their fixed order; every other folder
 * goes under its nearest ancestor the server lists, by the delimiter the server reported. Parents that
 * cannot be opened (\Noselect) stay as rows to expand, but only when something selectable is under them.
 * `collapsed` holds the paths whose children are hidden, the folder being read included if it is under one:
 * the arrows fold whatever the page shows. `order` is the order the user gave by hand (the `folderOrder`
 * preference): among siblings, the paths it lists come first, in its order, then the others as
 * above. A row is returned with its depth and parent, in display order.
 */
export function folderTree<F extends TreeFolder>(
  list: F[],
  collapsed: ReadonlySet<string>,
  order: readonly string[] = [],
): TreeRow<F>[] {
  const flat = sidebarFolders(list);
  const topLevel = new Set(
    flat
      .filter((f) => f.path === 'Promotions' || (folderRole(f) !== 'other' && !hasOtherRole(f, flat)))
      .map((f) => f.path),
  );
  const byPath = new Map(list.map((f) => [f.path, f]));
  const known = new Set(byPath.keys());
  const children = new Map<string, F[]>();
  const roots: F[] = [];
  const place = (f: F) => {
    const parent = topLevel.has(f.path) ? null : nearestParent(f.path, f.delimiter, known);
    if (parent === null) roots.push(f);
    else children.set(parent, [...(children.get(parent) ?? []), f]);
  };
  // Selectable folders, plus the unselectable ones that have a descendant to show.
  const selectable = new Set(flat.map((f) => f.path));
  const shown = new Set(selectable);
  for (const f of flat) {
    for (let p = nearestParent(f.path, f.delimiter, known); p !== null; ) {
      const parent = byPath.get(p);
      if (!parent) break;
      shown.add(p);
      p = nearestParent(p, parent.delimiter, known);
    }
  }
  const ordered = [...shown].map((p) => byPath.get(p) as F);
  const rank = new Map(flat.map((f, i) => [f.path, i]));
  ordered.sort((a, b) => {
    const ta = topLevel.has(a.path);
    const tb = topLevel.has(b.path);
    if (ta && tb) return (rank.get(a.path) ?? 0) - (rank.get(b.path) ?? 0);
    if (ta !== tb) return ta ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
  for (const f of ordered) place(f);
  // A stable sort: the folders the user never placed keep the order above, after the placed ones.
  const userRank = new Map(order.map((p, i) => [p, i]));
  const byUser = (a: F, b: F) =>
    (userRank.get(a.path) ?? Number.MAX_SAFE_INTEGER) - (userRank.get(b.path) ?? Number.MAX_SAFE_INTEGER);
  const rows: TreeRow<F>[] = [];
  const walk = (f: F, depth: number, parent: string | null) => {
    const kids = (children.get(f.path) ?? []).sort(byUser);
    rows.push({ folder: f, depth, expandable: kids.length > 0, parent });
    if (!collapsed.has(f.path)) for (const k of kids) walk(k, depth + 1, f.path);
  };
  for (const f of roots.sort(byUser)) walk(f, 0, null);
  return rows;
}

function hasOtherRole<F extends Pick<Folder, 'path' | 'special_use'>>(f: F, flat: F[]): boolean {
  // The first folder of a role is the special one; a second claimant is shown among the others.
  return flat.find((x) => folderRole(x) === folderRole(f)) !== f;
}

/** The paths of the ancestors of `path`, to open them when it is the folder in the address. */
export function ancestorsOf(
  path: string | undefined,
  list: Pick<Folder, 'path' | 'delimiter'>[],
): Set<string> {
  const out = new Set<string>();
  const known = new Set(list.map((f) => f.path));
  let cur = path;
  const delimiter = list.find((f) => f.path === path)?.delimiter ?? null;
  while (cur) {
    const p = nearestParent(cur, delimiter, known);
    if (p === null) break;
    out.add(p);
    cur = p;
  }
  return out;
}
