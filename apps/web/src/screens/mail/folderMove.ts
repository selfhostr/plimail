// Moving a folder of the left column under another one, or to the top of its account. The server decides
// (mail.moveFolder, one IMAP RENAME, subfolders included) and refuses what is checked here too; the column
// uses these checks to grey out the drops and choices it would refuse, so a refusal is never a surprise.
import { useSyncExternalStore } from 'react';
import type { Folder } from '../../app/api.ts';
import { folderRole } from '../../shell/folders.ts';
import { resetDrop } from './dropPreview.ts';

type F = Pick<Folder, 'path' | 'delimiter' | 'special_use'>;

/** Where a folder goes: under a folder of its account, or to the top of it (`null`). */
export type MoveTarget = string | null;

export type MoveCheck = 'ok' | 'same' | 'protected' | 'into_itself' | 'exists' | 'no_hierarchy';

export function isUnder(path: string, of: string, delimiter: string | null): boolean {
  return path === of || (!!delimiter && path.startsWith(`${of}${delimiter}`));
}

/** The folder's last level. */
export function leafOf(folder: Pick<Folder, 'path' | 'delimiter'>): string {
  const d = folder.delimiter;
  if (!d) return folder.path;
  const cut = folder.path.lastIndexOf(d);
  return cut >= 0 ? folder.path.slice(cut + d.length) : folder.path;
}

/** INBOX and its delimiter when every other folder sits under INBOX (Courier), else nothing (as the server). */
export function rootPrefix(list: F[], delimiter: string): string {
  const inbox = list.find((f) => f.path.toUpperCase() === 'INBOX');
  const others = list.filter((f) => f !== inbox);
  if (!inbox || others.length === 0) return '';
  const prefix = `${inbox.path}${delimiter}`;
  return others.every((f) => f.path.startsWith(prefix)) ? prefix : '';
}

/** The path the folder would take under `target`; null when the server has no hierarchy. */
export function movedPath(list: F[], folder: F, target: MoveTarget): string | null {
  const d = folder.delimiter;
  if (!d) return target === null ? folder.path : null;
  const leaf = leafOf(folder);
  return target === null ? `${rootPrefix(list, d)}${leaf}` : `${target}${d}${leaf}`;
}

/** The parent the folder has now, as a move target: the one to go back to on "Annuler". */
export function currentParent(list: F[], folder: F): MoveTarget {
  const d = folder.delimiter;
  if (!d) return null;
  const cut = folder.path.lastIndexOf(d);
  if (cut < 0) return null;
  const parent = folder.path.slice(0, cut);
  return `${parent}${d}` === rootPrefix(list, d) ? null : parent;
}

/** Special folders (and INBOX) keep their place: the app and other clients find them there. */
export function isFixed(folder: Pick<Folder, 'path' | 'special_use'>): boolean {
  return folderRole(folder) !== 'other';
}

/** Whether `folder` can go under `target`, as the server would answer. */
export function moveCheck(list: F[], folder: F, target: MoveTarget): MoveCheck {
  const d = folder.delimiter;
  if (list.some((f) => isUnder(f.path, folder.path, d) && isFixed(f))) return 'protected';
  if (target !== null && isUnder(target, folder.path, d)) return 'into_itself';
  const next = movedPath(list, folder, target);
  if (next === null) return 'no_hierarchy';
  if (next === folder.path) return 'same';
  if (next.toUpperCase() === 'INBOX' || list.some((f) => f.path === next)) return 'exists';
  return 'ok';
}

/** Subfolders at any depth. */
export function subfolderCount(
  list: Pick<Folder, 'path'>[],
  folder: Pick<Folder, 'path' | 'delimiter'>,
): number {
  const d = folder.delimiter;
  if (!d) return 0;
  return list.filter((f) => f.path.startsWith(`${folder.path}${d}`)).length;
}

// ── The folder being dragged ──
// Kept outside React so every row of the column greys out or lights up while one folder is dragged.

export const FOLDER_DRAG = 'application/x-plimail-folder';

export type DraggedFolder = { accountId: string; folder: Folder; list: Folder[] };

let dragged: DraggedFolder | null = null;
const listeners = new Set<() => void>();

export function startFolderDrag(next: DraggedFolder) {
  resetDrop();
  dragged = next;
  // The row that started the drag may be gone by its end (the list was refetched): the end still clears it.
  window.addEventListener('dragend', endFolderDrag, { once: true });
  // Not at once: the Favoris section opens and pushes the rows down, and a browser whose dragged row moves while the drag
  // starts may give the drag up.
  setTimeout(() => {
    if (dragged === next) for (const l of listeners) l();
  }, 0);
}

export function endFolderDrag() {
  resetDrop();
  if (!dragged) return;
  dragged = null;
  for (const l of listeners) l();
}

export function draggedFolder(): DraggedFolder | null {
  return dragged;
}

export function useDraggedFolder(): DraggedFolder | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => dragged,
    () => null,
  );
}

/** The drop a dragged folder may make on a target of `accountId`: never across accounts. */
export function dropCheck(
  drag: DraggedFolder | null,
  accountId: string,
  target: MoveTarget,
): MoveCheck | null {
  if (!drag) return null;
  if (drag.accountId !== accountId) return 'protected';
  return moveCheck(drag.list, drag.folder, target);
}
