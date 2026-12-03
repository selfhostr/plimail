// Dragging messages from the list onto a folder of the left column moves them there. The list says what is
// being dragged; a folder accepts it only when every message belongs to its account (a move never crosses
// accounts), and hands the drop to the mail screen, which owns the move and its undo.
import { type DragEvent, useEffect, useEffectEvent, useState } from 'react';

export const DRAG_TYPE = 'application/x-plimail-messages';

export type Dragged = { ids: string[]; accountIds: string[] };

let dragging: Dragged | null = null;
let onDrop: ((folder: { accountId: string; path: string; label: string }) => void) | null = null;

/** Called by the list when a drag starts and ends. */
export function startDrag(e: DragEvent, payload: Dragged, label: string) {
  dragging = payload;
  e.dataTransfer.effectAllowed = 'move';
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
      font: '600 12px var(--font-ui)',
      textAlign: 'center',
    });
    ghost.append(badge);
  }
  document.body.append(ghost);
  e.dataTransfer.setDragImage?.(ghost, e.clientX - box.left, e.clientY - box.top);
  // The browser has taken its snapshot by the next task.
  setTimeout(() => ghost.remove(), 0);
}
