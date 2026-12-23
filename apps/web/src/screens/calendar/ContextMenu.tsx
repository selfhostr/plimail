import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef, useState } from 'react';
import { Popover } from 'react-aria-components';
import d from './CalendarManage.module.css';

export type MenuPoint = { x: number; y: number };

/** The right-click of an element: the point to open a menu at, and the handler that takes it. */
export function usePointMenu() {
  const [point, setPoint] = useState<MenuPoint | null>(null);
  return {
    point,
    close: () => setPoint(null),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setPoint({ x: e.clientX, y: e.clientY });
    },
  };
}

const under = (el: Element): MenuPoint => {
  const box = el.getBoundingClientRect();
  return { x: box.left + 8, y: box.bottom };
};

/**
 * The ways into the menu of a row of a list, whose menu is one for the whole list: a right click, the menu key and
 * Shift+F10. The keyboard has no pointer: the menu opens under the row.
 */
export function menuOn(open: (at: MenuPoint) => void) {
  return {
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      open(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : under(e.currentTarget));
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
      e.preventDefault();
      e.stopPropagation();
      open(under(e.currentTarget));
    },
  };
}

/** The same menu from an ordinary click, where the pointer is (under the element when a key pressed it). */
export const clickOpens = (open: (at: MenuPoint) => void) => (e: MouseEvent) =>
  open(e.detail > 0 ? { x: e.clientX, y: e.clientY } : under(e.currentTarget));

/** A popover opened where the pointer was: it anchors on a 1 px box at that point. */
export function PointPopover({
  point,
  onClose,
  label,
  className = d.popover ?? '',
  children,
}: {
  point: MenuPoint;
  onClose: () => void;
  /** The popover's accessible name (a dialog with no name fails the accessibility check). */
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span
        ref={anchor}
        aria-hidden="true"
        style={{ position: 'fixed', left: point.x, top: point.y, width: 1, height: 1, pointerEvents: 'none' }}
      />
      <Popover
        triggerRef={anchor}
        isOpen
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        aria-label={label}
        placement="bottom start"
        className={className}
      >
        {children}
      </Popover>
    </>
  );
}
