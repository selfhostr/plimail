import { type MouseEvent, type ReactNode, useRef, useState } from 'react';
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

/** A popover opened where the pointer was: it anchors on a 1 px box at that point. */
export function PointPopover({
  point,
  onClose,
  label,
  children,
}: {
  point: MenuPoint;
  onClose: () => void;
  /** The popover's accessible name (a dialog with no name fails the accessibility check). */
  label: string;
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
        className={d.popover}
      >
        {children}
      </Popover>
    </>
  );
}
