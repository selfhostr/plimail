import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Dialog, Popover } from 'react-aria-components';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { showDockEvent, usePublishDockEvent } from '../ai/dockEvent.ts';
import { useActions } from './actions.ts';
import { usePointMenu } from './ContextMenu.tsx';
import { cardVars } from './color.ts';
import { useDialogFocus } from './dialogFocus.ts';
import { columnAt, DRAG_THRESHOLD, moveSpan, resizeSpan, snap } from './drag.ts';
import { EventDetails } from './EventDetails.tsx';
import { EventMenu, SameEventMenu } from './EventMenu.tsx';
import n from './EventName.module.css';
import s from './EventPopover.module.css';
import { type Segment, spanOf } from './layout.ts';
import { isMerged, partsOf, type Shown } from './merge.ts';
import { daysOfDrag } from './shift.ts';
import g from './TimeGrid.module.css';
import { originText } from './whenText.ts';
import { addDays, instantAt, sameDay, wall } from './zone.ts';

type Props = {
  segment: { occurrence: Shown } & Partial<Pick<Segment, 'start' | 'end'>>;
  style: CSSProperties;
  className?: string;
  /** The face of the event inside the grid. */
  children: ReactNode;
  /** Timed events of the day grid can be moved and resized with the mouse. */
  draggable?: boolean;
  /**
   * All-day and several-days events move by whole days (and the last day's chip stretches the end): in the month
   * the cells are in rows of seven, in the week's all-day strip in one row.
   */
  dayDrag?: { weekRows: boolean; isLast: boolean };
  /** The minute of the day at the top of the grid the event is in (the grid may start later than midnight). */
  origin?: number;
  /** Pixels a minute of that grid. */
  scale?: number;
  /** Marks of the card the stylesheet draws, as `data-` attributes (past, ask, shared…). */
  flags?: Record<string, true | undefined>;
  /** The pointer of a drag is over the strip of hours before or after the grid: the grid opens that side. */
  onEdge?: (edge: 'before' | 'after') => void;
  /** Given while the grid folds the event away: it is there, hidden, and this unfolds it (a search leads to it). */
  onReveal?: (() => void) | undefined;
};

/** The columns of the grid the event is in (the day heads carry `data-col`), as they are now; none outside one. */
function gridColumns(from: HTMLElement | null): { left: number; right: number }[] {
  const heads = from?.closest('[data-grid]')?.querySelectorAll('[data-col]');
  const rects = [...(heads ?? [])].map((el) => el.getBoundingClientRect());
  // A grid that has no layout (every head at the same place) tells nothing: the caller falls back.
  return rects.length > 1 &&
    rects.every((r, i) => r.width > 0 && r.left > (rects[i - 1]?.left ?? Number.NEGATIVE_INFINITY))
    ? rects
    : [];
}

type DayDrag = {
  x: number;
  y: number;
  mode: 'move' | 'resize';
  w: number;
  h: number;
  moved: boolean;
  cols: { left: number; right: number }[];
  from: number;
};

type Drag = {
  x: number;
  y: number;
  mode: 'move' | 'resize';
  column: number;
  moved: boolean;
  cols: { left: number; right: number }[];
  from: number;
};

type Preview = { days: number; dx: number; start: number; end: number; mode: 'move' | 'resize' };

/** An event of a grid that opens its details in a popover, and (in the day grid) follows the mouse. */
export function EventPopover({
  segment,
  style,
  className,
  children,
  draggable = false,
  dayDrag,
  origin = 0,
  scale = 1,
  flags,
  onEdge,
  onReveal,
}: Props) {
  const { zone, move, moveDays, asked: wanted, claimOpen, calendarOf } = useActions();
  const o = segment.occurrence;
  const parts = partsOf(o);
  const merged = isMerged(o);
  // A drag moves one event: this one, or the only one of the group that can be edited. When several can, which
  // is meant cannot be told from the bar: the popover is the way.
  const editable = parts.filter((part) => !part.readOnly);
  const held = editable.length === 1 ? editable[0] : undefined;
  const title = o.summary || t.agenda.untitled;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = usePointMenu();
  const [asked, setAsked] = useState<string | null>(null);
  // The assistant is given one real event, never the group: the one asked for, else the first.
  const about = parts.find((part) => part.id === asked) ?? parts[0] ?? o;
  const show = (event: Occurrence) => {
    showDockEvent(event);
    setOpen(true);
  };
  usePublishDockEvent(about, open);
  const dialog = useDialogFocus(open);
  const drag = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  // A search, or a link of the assistant, that led here asks for this occurrence's details: they come up, and the event is brought into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `claimOpen` changes with the screen, not with what is asked
  useEffect(() => {
    // One event's details at a time: these make way for the ones asked for.
    if (wanted && !parts.some((part) => part.id === wanted)) setOpen(false);
    const found = parts.find((part) => claimOpen(part.id));
    if (!found) return;
    setAsked(found.id);
    onReveal?.();
    button.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    show(found);
  }, [parts.map((part) => part.id).join(), wanted]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const dayState = useRef<DayDrag | null>(null);
  const [dayPreview, setDayPreview] = useState<{
    days: number;
    mode: 'move' | 'resize';
    dx: number;
    dy: number;
  } | null>(null);
  const canDayDrag = !!dayDrag && !!held;
  // The end of the bar is the end of the event held, or pulling it would not do what it shows.
  const canStretch = canDayDrag && dayDrag.isLast && sameDay(spanOf(held, zone).last, spanOf(o, zone).last);

  const startDay = wall(new Date(o.start), zone).day;
  const sameDayEvent = !o.allDay && sameDay(startDay, wall(new Date(o.end), zone).day);
  const canDrag =
    draggable && sameDayEvent && !!held && segment.start !== undefined && segment.end !== undefined;
  const span = { start: segment.start ?? 0, end: segment.end ?? 0 };

  const previewOf = (d: Drag, e: PointerEvent): Preview => {
    const dy = (e.clientY - d.y) / scale;
    if (d.mode === 'resize') return { days: 0, dx: 0, ...resizeSpan(span, dy), mode: 'resize' };
    // Over the real columns when the grid has them (the weekend is narrower), else in steps of the event's own.
    const to = d.cols.length > 0 ? columnAt(d.cols, e.clientX) : d.from;
    const days =
      d.cols.length > 0 ? to - d.from : d.column > 0 ? Math.round((e.clientX - d.x) / d.column) : 0;
    const dx = d.cols.length > 0 ? (d.cols[to]?.left ?? 0) - (d.cols[d.from]?.left ?? 0) : d.column * days;
    return { days, dx, ...moveSpan(span, snap(dy)), mode: 'move' };
  };

  const dayOf = (d: DayDrag, e: PointerEvent) =>
    d.cols.length > 0
      ? columnAt(d.cols, e.clientX) - d.from
      : daysOfDrag(e.clientX - d.x, e.clientY - d.y, d.w, d.h, dayDrag?.weekRows ?? false);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (canDayDrag && e.button === 0) {
      // In the month a bar is laid over its week: a day is a seventh of it.
      const week = dayDrag?.weekRows ? button.current?.closest('[data-week]') : null;
      const cell = (week ?? button.current?.parentElement)?.getBoundingClientRect();
      const cols = dayDrag?.weekRows ? [] : gridColumns(button.current);
      dayState.current = {
        cols,
        from: columnAt(cols, e.clientX),
        x: e.clientX,
        y: e.clientY,
        mode: (e.target as HTMLElement).dataset.resize === 'true' ? 'resize' : 'move',
        w: (cell?.width ?? 0) / (week ? 7 : 1),
        h: cell?.height ?? 0,
        moved: false,
      };
      button.current?.setPointerCapture?.(e.pointerId);
      return;
    }
    if (!canDrag || e.button !== 0) return;
    const resize = (e.target as HTMLElement).dataset.resize === 'true';
    const cols = gridColumns(button.current);
    drag.current = {
      cols,
      from: columnAt(cols, e.clientX),
      x: e.clientX,
      y: e.clientY,
      mode: resize ? 'resize' : 'move',
      column: button.current?.parentElement?.getBoundingClientRect().width ?? 0,
      moved: false,
    };
    button.current?.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const dd = dayState.current;
    if (dd) {
      if (!dd.moved && Math.hypot(e.clientX - dd.x, e.clientY - dd.y) < DRAG_THRESHOLD) return;
      dd.moved = true;
      setDayPreview({ days: dayOf(dd, e), mode: dd.mode, dx: e.clientX - dd.x, dy: e.clientY - dd.y });
      return;
    }
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
    d.moved = true;
    if (onEdge) {
      for (const strip of document.querySelectorAll<HTMLElement>('[data-strip]')) {
        const r = strip.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom && r.height > 0)
          onEdge(strip.dataset.strip === 'before' ? 'before' : 'after');
      }
    }
    setPreview(previewOf(d, e));
  };

  const finish = (apply: boolean, e?: PointerEvent<HTMLButtonElement>) => {
    const dd = dayState.current;
    if (dd) {
      dayState.current = null;
      setDayPreview(null);
      if (!dd.moved) return;
      justDragged.current = true;
      setTimeout(() => {
        justDragged.current = false;
      }, 0);
      if (!apply || !e || !held) return;
      const days = dayOf(dd, e);
      if (days === 0) return;
      if (dd.mode === 'resize') moveDays(held, 0, days);
      else moveDays(held, days, 0);
      return;
    }
    const d = drag.current;
    drag.current = null;
    setPreview(null);
    if (!d?.moved) return;
    // The click that follows the release must not open the popover.
    justDragged.current = true;
    setTimeout(() => {
      justDragged.current = false;
    }, 0);
    if (!apply || !e || !held) return;
    const p = previewOf(d, e);
    if (p.days === 0 && p.start === span.start && p.end === span.end) return;
    const day = addDays(startDay, p.days);
    move(held, instantAt(day, p.start, zone), instantAt(day, p.end, zone));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (drag.current || dayState.current)) {
      e.stopPropagation();
      finish(false);
    }
  };

  const dragging = !!(preview || dayPreview);
  // What is dragged out of a group shows its own colour: the others stay.
  const shown: CSSProperties = {
    ...style,
    ...(merged && dragging && held ? cardVars(held, calendarOf(held.calendarId)) : {}),
  };
  if (dayPreview) {
    shown.transform =
      dayPreview.mode === 'move' ? `translate(${dayPreview.dx}px, ${dayPreview.dy}px)` : undefined;
    if (dayPreview.mode === 'resize') shown.width = `calc(100% + ${dayPreview.dx}px)`;
    shown.zIndex = 5;
    shown.opacity = 0.85;
  }
  if (preview) {
    const left = preview.mode === 'move' ? preview.dx : 0;
    shown.top = (preview.start - origin) * scale + 2;
    shown.height = Math.max((preview.end - preview.start) * scale - 4, 18);
    shown.transform = left ? `translateX(${left}px)` : undefined;
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className={[className, merged && (dragging ? n.held : n.merged)].filter(Boolean).join(' ')}
        hidden={!!onReveal}
        style={shown}
        title={originText(o, zone) ?? undefined}
        data-dragging={dragging || undefined}
        data-merged={merged || undefined}
        {...Object.fromEntries(Object.entries(flags ?? {}).map(([k, v]) => [`data-${k}`, v]))}
        onClick={() => {
          if (!justDragged.current) show(about);
        }}
        onContextMenu={menu.onContextMenu}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(true, e)}
        onPointerCancel={() => finish(false)}
        onKeyDown={onKeyDown}
      >
        {children}
        {canDrag && <span aria-hidden="true" data-resize="true" className={g.resize} />}
        {canStretch && <span aria-hidden="true" data-resize="true" className={g.resizeRight} />}
      </button>
      {menu.point &&
        (merged ? (
          <SameEventMenu occurrence={o} point={menu.point} onClose={menu.close} />
        ) : (
          <EventMenu occurrence={o} point={menu.point} onClose={menu.close} />
        ))}
      <Popover
        triggerRef={button}
        isOpen={open}
        onOpenChange={setOpen}
        placement="right top"
        offset={8}
        className={s.popover}
        // Inside <main>, so the open dialog is still within a landmark.
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Dialog ref={dialog} aria-label={title} className={s.dialog}>
          <EventDetails occurrence={o} close={() => setOpen(false)} asked={asked} />
        </Dialog>
      </Popover>
    </>
  );
}
