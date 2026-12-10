// Dragging messages from the list onto a folder of the left column moves them there. The list says what is
// being dragged; a folder accepts it only when every message belongs to its account (a move never crosses
// accounts), and hands the drop to the mail screen, which owns the move and its undo. A label of the left
// column takes messages of any account and puts itself on them.
import { type DragEvent, useEffect, useEffectEvent, useState } from 'react';

export const DRAG_TYPE = 'application/x-plimail-messages';

export type Dragged = { ids: string[]; accountIds: string[] };

let dragging: Dragged | null = null;
let onDrop: ((folder: { accountId: string; path: string; label: string }) => void) | null = null;
let onLabelDrop: ((ids: string[], labelId: string) => void) | null = null;

/** Called by the list when a drag starts and ends. */
export function startDrag(e: DragEvent, payload: Dragged, label: string) {
  dragging = payload;
  // Whatever the browser filled in for the element pressed (a favicon's URL): never a link to drop elsewhere.
  e.dataTransfer.clearData();
  // `copy` is a label dropped on: the messages stay where they are.
  e.dataTransfer.effectAllowed = 'copyMove';
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload));
  e.dataTransfer.setData('text/plain', label);
}

export function endDrag() {
  dragging = null;
}

/** The mail screen takes the drops while it is shown. */
export function useDropHandler(
  handler: (folder: { accountId: string; path: string; label: string }) => void,
) {
  const fire = useEffectEvent(handler);
  useEffect(() => {
    const h: typeof onDrop = (folder) => fire(folder);
    onDrop = h;
    return () => {
      if (onDrop === h) onDrop = null;
    };
  }, []);
}

/** The mail screen labels what is dropped on a label while it is shown. */
export function useLabelDropHandler(handler: (ids: string[], labelId: string) => void) {
  const fire = useEffectEvent(handler);
  useEffect(() => {
    const h: typeof onLabelDrop = (ids, labelId) => fire(ids, labelId);
    onLabelDrop = h;
    return () => {
      if (onLabelDrop === h) onLabelDrop = null;
    };
  }, []);
}

/** Props for a label of the left column, and whether messages are held over it. */
export function useLabelDrop(labelId: string) {
  const [over, setOver] = useState(false);
  const takes = () => !!dragging && !!onLabelDrop;
  return {
    isOver: over,
    dropProps: {
      onDragOver: (e: DragEvent) => {
        if (!takes()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!over) setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        if (!takes() || !dragging) return;
        e.preventDefault();
        onLabelDrop?.(dragging.ids, labelId);
        dragging = null;
      },
    },
  };
}

function accepts(accountId: string): boolean {
  return !!dragging && !!onDrop && dragging.accountIds.every((a) => a === accountId);
}

/** Props for a folder link of the left column, and whether messages are held over it. */
export function useFolderDrop(accountId: string, path: string, label: string) {
  const [over, setOver] = useState(false);
  return {
    isOver: over,
    dropProps: {
      onDragOver: (e: DragEvent) => {
        if (!accepts(accountId)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!over) setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        if (!accepts(accountId)) return;
        e.preventDefault();
        onDrop?.({ accountId, path, label });
        dragging = null;
      },
    },
  };
}

/**
 * The drag image is the message's whole row, at its size in the list, half transparent and shown as selected;
 * several messages add a count badge. The browser's own image is that of the link inside the row, a small white box.
 */
export function setRowDragImage(e: DragEvent, count: number) {
  const row = (e.currentTarget as HTMLElement | null)?.closest<HTMLElement>('[data-row]');
  if (!row) return;
  const box = row.getBoundingClientRect();
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('data-row');
  ghost.setAttribute('data-checked', '');
  Object.assign(ghost.style, {
    position: 'fixed',
    top: '-1000px',
    left: '-1000px',
    // The app has no global border-box: without it the row's padding is added to the size set here.
    boxSizing: 'border-box',
    margin: '0',
    width: `${box.width}px`,
    height: `${box.height}px`,
    opacity: '0.5',
    pointerEvents: 'none',
  });
  if (count > 1) {
    const badge = document.createElement('span');
    badge.textContent = String(count);
    Object.assign(badge.style, {
      position: 'absolute',
      top: '4px',
      right: '8px',
      minWidth: '22px',
      padding: '2px 6px',
      borderRadius: '11px',
      background: 'var(--c-primary)',
      color: 'var(--c-on-primary)',
      font: '600 var(--fs-sm) var(--font-ui)',
      textAlign: 'center',
    });
    ghost.append(badge);
  }
  document.body.append(ghost);
  e.dataTransfer.setDragImage?.(ghost, e.clientX - box.left, e.clientY - box.top);
  // The browser has taken its snapshot by the next task.
  setTimeout(() => ghost.remove(), 0);
}

const SVG = 'http://www.w3.org/2000/svg';

/**
 * The drag image of a folder of the left column: a pill with the folder icon, its name (cut with "…") and how
 * many subfolders go with it, in the app's colours. Without it the browser shows the link's URL, as if a link
 * were being dragged.
 */
export function setFolderDragImage(e: DragEvent, label: string, subfolders: string | null) {
  const pill = document.createElement('div');
  pill.setAttribute('data-drag-preview', 'folder');
  Object.assign(pill.style, {
    position: 'fixed',
    top: '-1000px',
    left: '-1000px',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    maxWidth: '280px',
    height: '34px',
    padding: '0 14px 0 10px',
    border: '1px solid var(--c-selected-line)',
    borderRadius: '17px',
    background: 'var(--c-surface-2)',
    boxShadow: 'var(--shadow-float)',
    color: 'var(--c-ink)',
    font: '500 var(--fs-md) var(--font-ui)',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
  });
  const icon = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    width: '16',
    height: '16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.6',
    'stroke-linejoin': 'round',
  }))
    icon.setAttribute(k, v);
  icon.style.flexShrink = '0';
  icon.style.color = 'var(--c-ink-2)';
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute(
    'd',
    'M3 7.5V18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-8L10 5.5H4a1 1 0 0 0-1 1z',
  );
  icon.append(path);
  const name = document.createElement('span');
  name.textContent = label;
  Object.assign(name.style, { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0' });
  pill.append(icon, name);
  if (subfolders) {
    const more = document.createElement('span');
    more.textContent = subfolders;
    Object.assign(more.style, { flexShrink: '0', color: 'var(--c-ink-2)', fontSize: 'var(--fs-sm)' });
    pill.append(more);
  }
  document.body.append(pill);
  e.dataTransfer.setDragImage?.(pill, 16, 17);
  // The browser has taken its snapshot by the next task.
  setTimeout(() => pill.remove(), 0);
}
