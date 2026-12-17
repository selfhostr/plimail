import { type CSSProperties, type PointerEvent, useLayoutEffect, useRef, useState } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';
import type { WorkingHours } from '../../settings/calendar/calendarPrefs.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { eventVars } from './color.ts';
import { DRAG_THRESHOLD, slotFromGesture } from './drag.ts';
import { EventPopover } from './EventPopover.tsx';
import { Pin } from './icons.tsx';
import { allDaySpan, daySegments } from './layout.ts';
import s from './TimeGrid.module.css';
import {
  dayLong,
  dayNumber,
  hourLabel,
  isoDay,
  sameDay,
  timeLabel,
  timeRange,
  wall,
  weekdayShort,
} from './zone.ts';

const FIRST_HOUR = 8;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

export type Slot = { day: Date; start: number; end: number };

type Props = {
  /** The days of the grid: one for the day view, seven for the week. */
  days: Date[];
  now: Date;
  zone: string;
  events: Occurrence[];
  calendars: Calendar[];
  /** The event being drafted, drawn where it will be. */
  ghost: (Slot & { label: string }) | null;
  /** Whole hours; the rest of the day, and the weekend, are drawn in a different shade. */
  workingHours: WorkingHours;
};

/** The days as columns over a one-hour grid (1 px a minute), scrolled to the morning. */
/** The current-time line, which « Aujourd'hui » brings into view when the period shown holds today. */
export const NOW_LINE = 'agenda-now';

export function TimeGrid({ days, now, zone, events, calendars, ghost, workingHours }: Props) {
  const { create } = useActions();
  const [gesture, setGesture] = useState<{
    day: Date;
    anchor: number;
    current: number;
    moved: boolean;
  } | null>(null);
  const cols = { '--cols': days.length } as CSSProperties;
  const today = wall(now, zone);
  const todayIndex = days.findIndex((d) => sameDay(d, today.day));
  const byCalendar = new Map(calendars.map((c) => [c.id, c]));

  const allDay = events.filter((e) => e.allDay);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = FIRST_HOUR * 60;
  }, []);

  return (
    <>
      <div className={s.head} style={cols}>
        <span />
        {days.map((d) => {
          const isToday = sameDay(d, today.day);
          return (
            <div key={d.getTime()} className={s.dayHead}>
              <span className="sr-only">{dayLong(d)}</span>
              <span aria-hidden="true" className={s.dayName}>
                {weekdayShort(d)}
              </span>
              <span aria-hidden="true" className={s.dayNumber} data-today={isToday || undefined}>
                {dayNumber(d)}
              </span>
            </div>
          );
        })}
      </div>

      {allDay.length > 0 && (
        <div className={s.allDay} style={cols}>
          <span className={s.allDayLabel}>{t.agenda.allDay}</span>
          {days.map((d) => (
            <div key={d.getTime()} className={s.allDayCell}>
              {allDay
                .filter((e) => {
                  const { first, last } = allDaySpan(e);
                  return d.getTime() >= first.getTime() && d.getTime() <= last.getTime();
                })
                .map((e) => (
                  <EventPopover
                    key={e.id}
                    segment={{ occurrence: e }}
                    calendar={byCalendar.get(e.calendarId)}
                    className={s.allDayEvent}
                    style={eventVars(e, byCalendar.get(e.calendarId))}
                    dayDrag={{ weekRows: false, isLast: sameDay(allDaySpan(e).last, d) }}
                  >
                    {e.summary || t.agenda.untitled}
                  </EventPopover>
                ))}
            </div>
          ))}
        </div>
      )}

      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region has to be reachable by keyboard */}
      <section ref={scroller} className={s.scroller} tabIndex={0} aria-label={t.agenda.grid}>
        <div className={s.body} style={cols} data-print-body>
          <div className={s.hours} aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} className={s.hour}>
                {h === 0 ? '' : hourLabel(h)}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const live =
              gesture && sameDay(gesture.day, d)
                ? slotFromGesture(gesture.anchor, gesture.current, gesture.moved)
                : null;
            const shownGhost = live
              ? { start: live.start, end: live.end, label: '' }
              : ghost && sameDay(ghost.day, d)
                ? ghost
                : null;
            return (
              <div
                key={d.getTime()}
                className={s.column}
                data-day={isoDay(d)}
                data-weekend={d.getUTCDay() % 6 === 0 || undefined}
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
                  create({ day: d, ...slotFromGesture(gesture.anchor, gesture.current, gesture.moved) });
                }}
                onPointerCancel={() => setGesture(null)}
              >
                {d.getUTCDay() % 6 === 0 ? (
                  <div className={s.off} data-off="day" style={{ top: 0, height: 1440 }} />
                ) : (
                  <>
                    {workingHours.start > 0 && (
                      <div
                        className={s.off}
                        data-off="before"
                        style={{ top: 0, height: workingHours.start * 60 }}
                      />
                    )}
                    {workingHours.end < 24 && (
                      <div
                        className={s.off}
                        data-off="after"
                        style={{ top: workingHours.end * 60, height: (24 - workingHours.end) * 60 }}
                      />
                    )}
                  </>
                )}
                {shownGhost && (
                  <div
                    aria-hidden="true"
                    className={s.ghost}
                    style={{
                      top: shownGhost.start + 2,
                      height: Math.max(shownGhost.end - shownGhost.start - 4, 18),
                    }}
                  >
                    {shownGhost.label}
                  </div>
                )}
                {daySegments(events, d, zone).map((seg) => {
                  const o = seg.occurrence;
                  const height = Math.max(seg.end - seg.start - 4, 18);
                  const style: CSSProperties = {
                    ...eventVars(o, byCalendar.get(o.calendarId)),
                    top: seg.start + 2,
                    height,
                    left: `calc(${(seg.lane / seg.lanes) * 100}% + 4px)`,
                    right: `calc(${((seg.lanes - seg.lane - 1) / seg.lanes) * 100}% + 4px)`,
                  };
                  return (
                    <EventPopover
                      key={`${o.id}-${seg.start}`}
                      segment={seg}
                      calendar={byCalendar.get(o.calendarId)}
                      className={s.event}
                      style={style}
                      draggable
                    >
                      <span className={s.eventTitle}>{o.summary || t.agenda.untitled}</span>
                      <span className={s.eventTime}>
                        {timeRange(new Date(o.start), new Date(o.end), zone)}
                      </span>
                      {o.location && (
                        <span className={s.eventLocation}>
                          <Pin />
                          <span className={s.eventLocationText}>{o.location}</span>
                        </span>
                      )}
                    </EventPopover>
                  );
                })}
              </div>
            );
          })}
          {todayIndex >= 0 && (
            <div
              id={NOW_LINE}
              role="img"
              aria-label={t.agenda.now(timeLabel(now, zone))}
              className={s.now}
              data-noprint
              style={{ top: today.minutes }}
            >
              <div
                className={s.nowLine}
                style={{ marginLeft: `calc((100% / ${days.length}) * ${todayIndex})` }}
              >
                <span className={s.nowDot} />
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
