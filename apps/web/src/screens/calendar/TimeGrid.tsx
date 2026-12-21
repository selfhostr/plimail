import { type CSSProperties, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';
import type { WorkingHours } from '../../settings/calendar/calendarPrefs.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { allDayBars, columnWidths, dayHours, isWeekend, nextUp, weekHours } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { DRAG_THRESHOLD, slotFromGesture } from './drag.ts';
import { EventPopover } from './EventPopover.tsx';
import { type Edge, useEdges } from './edges.ts';
import { allDaySpan, daySegmentsIn } from './layout.ts';
import { tc } from './moreStrings.ts';
import s from './TimeGrid.module.css';
import {
  clockLabel,
  dayLong,
  dayNumber,
  isoDay,
  sameDay,
  timeLabel,
  timeRange,
  wall,
  weekdayShort,
} from './zone.ts';

const FIRST_HOUR = 8;
/** The shortest a card is drawn, so that a quarter of an hour can still be pressed. */
const MIN_CARD = 22;

export type Slot = { day: Date; start: number; end: number };

type Props = {
  /** The days of the grid: one for the day view, seven for the week. */
  days: Date[];
  now: Date;
  zone: string;
  /** The occurrences of the days (the day view may be given the whole week; the other days are ignored). */
  events: Occurrence[];
  calendars: Calendar[];
  /** The event being drafted, drawn where it will be. */
  ghost: (Slot & { label: string }) | null;
  /** Whole hours; the week shows them, the day widens them to hold its events, the rest is shaded. */
  workingHours: WorkingHours;
};

/** The current-time line, which « Aujourd'hui » brings into view when the period shown holds today. */
export const NOW_LINE = 'agenda-now';

/** What a card says of its state: over, or an invitation still unanswered. */
function stateOf(o: Occurrence, now: Date, today: Date): { past?: true; ask?: true } {
  const over = o.allDay ? allDaySpan(o).last.getTime() < today.getTime() : new Date(o.end) <= now;
  return {
    ...(over ? { past: true as const } : {}),
    ...(o.myStatus === 'NEEDS-ACTION' ? { ask: true as const } : {}),
  };
}

/** The days as columns over a one-hour grid (at least 1 px a minute, stretched to the screen), scrolled to the morning. */
export function TimeGrid({ days, now, zone, events, calendars, ghost, workingHours }: Props) {
  const { create } = useActions();
  const [gesture, setGesture] = useState<{
    day: Date;
    anchor: number;
    current: number;
    moved: boolean;
  } | null>(null);
  const single = days.length === 1;
  const template = `104px ${columnWidths(days)}`;
  const cols = { '--cols': days.length, gridTemplateColumns: template } as CSSProperties;
  const today = wall(now, zone);
  const todayIndex = days.findIndex((d) => sameDay(d, today.day));
  const byCalendar = new Map(calendars.map((c) => [c.id, c]));

  const first = days[0] as Date;
  const base = single ? dayHours(workingHours, events, first, zone) : weekHours(workingHours);
  // The edges of the working hours: each can be opened to the whole day, and stays so in the session.
  const edges = useEdges();
  const hasEdge = { before: base.from > 0, after: base.to < 1440 };
  const hours = {
    from: edges.open.before && hasEdge.before ? 0 : base.from,
    to: edges.open.after && hasEdge.after ? 1440 : base.to,
  };
  const { from, to } = hours;
  const perDay = days.map((day) => ({ day, ...daySegmentsIn(events, day, zone, hours) }));
  const bars = allDayBars(events, days);
  const next = single && todayIndex >= 0 ? nextUp(events, now, zone) : null;
  const hourMarks = Array.from({ length: Math.ceil((to - from) / 60) }, (_, i) => from / 60 + i);
  const nowTop = today.minutes - from;
  const nowShown = todayIndex >= 0 && today.minutes >= from && today.minutes < to;

  const scroller = useRef<HTMLDivElement>(null);
  // The hours on show stretch to the height of the screen: never less than a pixel a minute, then it scrolls.
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const pad = Number.parseFloat(getComputedStyle(el).paddingTop) || 0;
      setRoom(el.clientHeight - pad);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const scale = Math.max(1, room / (to - from));
  const px = (minutes: number) => minutes * scale;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls to the morning when the hours on show change
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = Math.max(FIRST_HOUR * 60 - from, 0) * scale;
  }, [from]);

  const strip = (which: 'before' | 'after') => (
    <div className={s.strip} style={cols} data-strip={which}>
      <button
        type="button"
        className={s.stripLabel}
        aria-expanded={edges.open[which]}
        title={edges.open[which] ? tc.edgeFold : tc.edgeUnfold}
        onClick={() => edges.set(which, !edges.open[which])}
      >
        {which === 'before' ? tc.before(clockLabel(base.from)) : tc.after(clockLabel(base.to))}
      </button>
      {perDay.map((p) => (
        <div key={p.day.getTime()} className={s.stripCell}>
          {p[which].map((seg) => {
            const o = seg.occurrence;
            return (
              <EventPopover
                key={`${o.id}-${seg.start}`}
                segment={seg}
                calendar={byCalendar.get(o.calendarId)}
                className={s.chip}
                style={cardVars(o, byCalendar.get(o.calendarId))}
                flags={{ card: true, ...stateOf(o, now, today.day) }}
              >
                {timeLabel(new Date(o.start), zone)} {o.summary || t.agenda.untitled}
              </EventPopover>
            );
          })}
        </div>
      ))}
    </div>
  );

  return (
    <div className={s.root} data-grid data-single={single || undefined}>
      {!single && (
        <div className={s.head} style={cols}>
          <span />
          {days.map((d) => {
            const isToday = sameDay(d, today.day);
            return (
              <div key={d.getTime()} className={s.dayHead} data-col data-weekend={isWeekend(d) || undefined}>
                <span className="sr-only">{dayLong(d)}</span>
                <span aria-hidden="true" className={s.dayNumber} data-today={isToday || undefined}>
                  {dayNumber(d)}
                </span>
                <span aria-hidden="true" className={s.dayName}>
                  {weekdayShort(d)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {bars.length > 0 && (
        <div className={s.allDay} style={cols}>
          <span className={s.allDayLabel}>{t.agenda.allDay}</span>
          <div className={s.allDayArea} style={{ gridTemplateColumns: columnWidths(days) }}>
            {bars.map((b) => {
              const e = b.occurrence;
              return (
                <EventPopover
                  key={e.id}
                  segment={{ occurrence: e }}
                  calendar={byCalendar.get(e.calendarId)}
                  className={s.allDayEvent}
                  style={{
                    ...cardVars(e, byCalendar.get(e.calendarId)),
                    gridColumn: `${b.col + 1} / span ${b.span}`,
                    gridRow: b.row + 1,
                  }}
                  dayDrag={{ weekRows: false, isLast: !b.continuesAfter }}
                  flags={{
                    card: true,
                    ...stateOf(e, now, today.day),
                    ...(b.continuesBefore ? { 'cut-start': true as const } : {}),
                    ...(b.continuesAfter ? { 'cut-end': true as const } : {}),
                  }}
                >
                  {e.summary || t.agenda.untitled}
                </EventPopover>
              );
            })}
          </div>
        </div>
      )}

      {hasEdge.before && strip('before')}

      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region has to be reachable by keyboard */}
      <section ref={scroller} className={s.scroller} tabIndex={0} aria-label={t.agenda.grid}>
        <div
          className={s.body}
          style={{ ...cols, height: px(to - from), '--hour': `${px(60)}px` } as CSSProperties}
          data-print-body
        >
          <div className={s.hours} aria-hidden="true">
            {hourMarks.map((h) => (
              <span key={h} className={s.hour}>
                {h === 0 ? '' : clockLabel(h * 60)}
              </span>
            ))}
            {nowShown && (
              <span className={s.nowPill} data-noprint style={{ top: px(nowTop) - 9 }}>
                {timeLabel(now, zone)}
              </span>
            )}
          </div>
          {perDay.map(({ day: d, inside }, index) => {
            const live =
              gesture && sameDay(gesture.day, d)
                ? slotFromGesture(
                    gesture.anchor / scale + from,
                    gesture.current / scale + from,
                    gesture.moved,
                  )
                : null;
            const shownGhost = live
              ? { start: live.start, end: live.end, label: '' }
              : ghost && sameDay(ghost.day, d)
                ? ghost
                : null;
            const weekend = isWeekend(d);
            return (
              <div
                key={d.getTime()}
                className={s.column}
                data-day={isoDay(d)}
                data-weekend={weekend || undefined}
                data-creating={gesture ? true : undefined}
                onPointerDown={(e) => {
                  if (e.button !== 0 || e.target !== e.currentTarget) return;
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  setGesture({ day: d, anchor: y, current: y, moved: false });
                }}
                onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
                  if (!gesture || !sameDay(gesture.day, d)) return;
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  setGesture({
                    ...gesture,
                    current: y,
                    moved: gesture.moved || Math.abs(y - gesture.anchor) >= DRAG_THRESHOLD,
                  });
                }}
                onPointerUp={() => {
                  if (!gesture || !sameDay(gesture.day, d)) return;
                  setGesture(null);
                  create({
                    day: d,
                    ...slotFromGesture(
                      gesture.anchor / scale + from,
                      gesture.current / scale + from,
                      gesture.moved,
                    ),
                  });
                }}
                onPointerCancel={() => setGesture(null)}
              >
                {weekend ? (
                  <div className={s.off} data-off="day" style={{ top: 0, height: px(to - from) }} />
                ) : (
                  <>
                    {workingHours.start * 60 > from && (
                      <div
                        className={s.off}
                        data-off="before"
                        style={{ top: 0, height: px(workingHours.start * 60 - from) }}
                      />
                    )}
                    {workingHours.end * 60 < to && (
                      <div
                        className={s.off}
                        data-off="after"
                        style={{
                          top: px(workingHours.end * 60 - from),
                          height: px(to - workingHours.end * 60),
                        }}
                      />
                    )}
                  </>
                )}
                {shownGhost && shownGhost.end > from && shownGhost.start < to && (
                  <div
                    aria-hidden="true"
                    className={s.ghost}
                    style={{
                      top: px(shownGhost.start - from) + 2,
                      height: Math.max(px(shownGhost.end - shownGhost.start) - 4, 18),
                    }}
                  >
                    {shownGhost.label}
                  </div>
                )}
                {inside.map((seg) => {
                  const o = seg.occurrence;
                  const state = stateOf(o, now, today.day);
                  const top = px(Math.max(seg.start, from) - from);
                  const height = Math.max(
                    px(Math.min(seg.end, to) - Math.max(seg.start, from)) - 4,
                    MIN_CARD,
                  );
                  const style: CSSProperties = {
                    ...cardVars(o, byCalendar.get(o.calendarId)),
                    top: top + 2,
                    height,
                    left: `calc(${(seg.lane / seg.lanes) * 100}% + 4px)`,
                    right: `calc(${((seg.lanes - seg.lane - 1) / seg.lanes) * 100}% + 4px)`,
                  };
                  const range = timeRange(new Date(o.start), new Date(o.end), zone);
                  const detail = placeOf(o);
                  return (
                    <EventPopover
                      key={`${o.id}-${seg.start}`}
                      segment={seg}
                      calendar={byCalendar.get(o.calendarId)}
                      className={s.event}
                      style={style}
                      draggable
                      origin={from}
                      scale={scale}
                      onEdge={(edge) => edges.set(edge, true)}
                      flags={{ card: true, ...state, ...(seg.lanes > 1 ? { shared: true as const } : {}) }}
                    >
                      <span className={s.eventMain}>
                        <span className={s.eventTitle}>{o.summary || t.agenda.untitled}</span>
                        <span className={s.eventTime}>
                          {seg.lanes > 1 ? timeLabel(new Date(o.start), zone) : range}
                        </span>
                        {detail && <span className={s.eventPlace}>{detail}</span>}
                      </span>
                      {next && next.occurrence.id === o.id && (
                        <span className={s.soon}>{tc.soon(next.minutes)}</span>
                      )}
                      {single && <span className={s.eventRange}>{range}</span>}
                    </EventPopover>
                  );
                })}
                {nowShown && index === todayIndex && (
                  <div
                    id={NOW_LINE}
                    role="img"
                    aria-label={t.agenda.now(timeLabel(now, zone))}
                    className={s.now}
                    data-noprint
                    style={{ top: px(nowTop) }}
                  >
                    <span className={s.nowDot} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {hasEdge.after && strip('after')}
    </div>
  );
}

/** The second line of a card: where it is, and that an answer is waited for. */
function placeOf(o: Occurrence): string {
  return [o.location, o.myStatus === 'NEEDS-ACTION' ? tc.toAnswer : null].filter(Boolean).join(', ');
}
