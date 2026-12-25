import { type CSSProperties, type PointerEvent, useLayoutEffect, useRef, useState } from 'react';
import type { Occurrence } from '../../app/api.ts';
import type { WorkingHours } from '../../settings/calendar/calendarPrefs.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { isLong, isWeekend } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { DRAG_THRESHOLD, slotFromGesture } from './drag.ts';
import { useCalendarNames } from './EventName.tsx';
import { EventPopover } from './EventPopover.tsx';
import { allDaySpan, daySegments, type Segment } from './layout.ts';
import { isMerged } from './merge.ts';
import { tc } from './moreStrings.ts';
import s from './TimeGrid.module.css';
import { WeekRows } from './WeekRows.tsx';
import {
  clockLabel,
  dayLong,
  dayNumber,
  isoDay,
  sameDay,
  timeLabel,
  timeRange,
  wall,
  weekdayLong,
  weekdayShort,
} from './zone.ts';

/** An hour, the same height whatever the week or the window: the 24 of them scroll. */
export const HOUR_HEIGHT = 63;
const SCALE = HOUR_HEIGHT / 60;
const px = (minutes: number) => minutes * SCALE;
const HOURS = Array.from({ length: 24 }, (_, i) => i);
/** The shortest a card is drawn, so that a quarter of an hour can still be pressed. */
const MIN_CARD = 22;
/** The heights, in pixels, of what a card holds: its padding, its title, each line after. */
const PADDING = 14;
const TITLE = 17;
const LINE = 17;
const NOTES_GAP = 4;

export type Slot = { day: Date; start: number; end: number };

type Props = {
  /** The seven days of the week. */
  days: Date[];
  now: Date;
  zone: string;
  /** What the hours show: events held by several calendars are one. */
  events: Occurrence[];
  /** The same events apart, for the rows of the calendars above the hours. */
  apart: Occurrence[];
  /** The calendars, in the order of their rows. */
  calendars: readonly string[];
  /** The event being drafted, drawn where it will be. */
  ghost: (Slot & { label: string }) | null;
  workingHours: WorkingHours;
};

/** The current-time line, which « Aujourd'hui » brings into view when the period shown holds today. */
export const NOW_LINE = 'agenda-now';

/** What a card says of its state: over, or an invitation still unanswered. */
export function stateOf(o: Occurrence, now: Date, today: Date): { past?: true; ask?: true } {
  const over = o.allDay ? allDaySpan(o).last.getTime() < today.getTime() : new Date(o.end) <= now;
  return {
    ...(over ? { past: true as const } : {}),
    ...(o.myStatus === 'NEEDS-ACTION' ? { ask: true as const } : {}),
  };
}

/** The week: a column a day over 24 hours of one height, opened on the working hours or on now. */
export function TimeGrid({ days, now, zone, events, apart, calendars, ghost, workingHours }: Props) {
  const { create } = useActions();
  const [gesture, setGesture] = useState<{
    day: Date;
    anchor: number;
    current: number;
    moved: boolean;
  } | null>(null);
  const today = wall(now, zone);
  const todayIndex = days.findIndex((d) => sameDay(d, today.day));
  const nowTop = px(today.minutes);
  const timed = events.filter((e) => !isLong(e));

  const scroller = useRef<HTMLElement>(null);
  const opens = workingHours.start * 60;
  // Early or late in the day, today's week opens on the current time; else on the start of work.
  const onNow = todayIndex >= 0 && (today.minutes < opens || today.minutes > opens + 360);
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens once, and again when the working hours arrive
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = Math.max(px(onNow ? today.minutes - 120 : opens), 0);
  }, [opens]);

  return (
    <div className={s.root} data-grid>
      <div className={`${s.columns} ${s.head}`}>
        <span />
        {days.map((d) => {
          const isToday = sameDay(d, today.day);
          return (
            <div key={d.getTime()} className={s.dayHead} data-col data-today={isToday || undefined}>
              <span className="sr-only">{dayLong(d)}</span>
              <span aria-hidden="true" className={s.dayNumber}>
                {dayNumber(d)}
              </span>
              <span aria-hidden="true" className={s.dayName}>
                <span className={s.longName}>{weekdayLong(d)}</span>
                <span className={s.shortName}>{weekdayShort(d)}</span>
              </span>
            </div>
          );
        })}
      </div>

      <WeekRows days={days} now={now} zone={zone} events={apart} calendars={calendars} />

      <section
        ref={scroller}
        className={s.scroller}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region has to be reachable by keyboard
        tabIndex={0}
        aria-label={t.agenda.grid}
        data-scroll
      >
        <div className={`${s.columns} ${s.body}`} style={{ height: px(1440) }} data-print-body>
          <div className={s.rules} aria-hidden="true">
            {HOURS.map((h) => (
              <div key={h} className={s.rule} style={{ height: HOUR_HEIGHT }} />
            ))}
          </div>
          <div className={s.hours} aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} className={s.hour} style={{ height: HOUR_HEIGHT }}>
                {clockLabel(h * 60)}
              </span>
            ))}
          </div>
          {days.map((d, index) => {
            const live =
              gesture && sameDay(gesture.day, d)
                ? slotFromGesture(gesture.anchor / SCALE, gesture.current / SCALE, gesture.moved)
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
                data-today={index === todayIndex || undefined}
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
                    ...slotFromGesture(gesture.anchor / SCALE, gesture.current / SCALE, gesture.moved),
                  });
                }}
                onPointerCancel={() => setGesture(null)}
              >
                {weekend ? (
                  <div className={s.off} data-off="day" style={{ top: 0, height: px(1440) }} />
                ) : (
                  <>
                    {workingHours.start > 0 && (
                      <div
                        className={s.off}
                        data-off="before"
                        style={{ top: 0, height: px(workingHours.start * 60) }}
                      />
                    )}
                    {workingHours.end < 24 && (
                      <div
                        className={s.off}
                        data-off="after"
                        style={{ top: px(workingHours.end * 60), height: px(1440 - workingHours.end * 60) }}
                      />
                    )}
                  </>
                )}
                {shownGhost && (
                  <div
                    aria-hidden="true"
                    className={s.ghost}
                    style={{
                      top: px(shownGhost.start) + 2,
                      height: Math.max(px(shownGhost.end - shownGhost.start) - 4, 18),
                    }}
                  >
                    {shownGhost.label}
                  </div>
                )}
                {daySegments(timed, d, zone).map((seg) => (
                  <Card
                    key={`${seg.occurrence.id}-${seg.start}`}
                    segment={seg}
                    state={stateOf(seg.occurrence, now, today.day)}
                  />
                ))}
                {index === todayIndex && (
                  <div
                    id={NOW_LINE}
                    role="img"
                    aria-label={t.agenda.now(timeLabel(now, zone))}
                    className={s.now}
                    data-noprint
                    style={{ top: nowTop }}
                  >
                    <span className={s.nowDot} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

/** A timed event: what fits in its height, whole lines only. */
function Card({ segment: seg, state }: { segment: Segment; state: { past?: true; ask?: true } }) {
  const { zone, calendarOf } = useActions();
  const namesOf = useCalendarNames();
  const o = seg.occurrence;
  const height = Math.max(px(seg.end - seg.start) - 4, MIN_CARD);
  let room = height - PADDING - TITLE;
  const take = (wanted: unknown) => {
    if (!wanted || room < LINE) return false;
    room -= LINE;
    return true;
  };
  const time = take(true);
  const names = isMerged(o) ? namesOf(o) : '';
  const showNames = take(names);
  const place = [o.location, o.myStatus === 'NEEDS-ACTION' ? tc.toAnswer : null].filter(Boolean).join(', ');
  const showPlace = take(place);
  const lines = o.description ? Math.floor((room - NOTES_GAP) / LINE) : 0;
  return (
    <EventPopover
      segment={seg}
      className={s.event}
      style={{
        ...cardVars(o, calendarOf(o.calendarId)),
        top: px(seg.start) + 2,
        height,
        left: `calc(${(seg.lane / seg.lanes) * 100}% + 4px)`,
        right: `calc(${((seg.lanes - seg.lane - 1) / seg.lanes) * 100}% + 6px)`,
      }}
      draggable
      scale={SCALE}
      flags={{ card: true, ...state, ...(height < 32 ? { short: true as const } : {}) }}
    >
      <span className={s.eventMain}>
        <span className={s.eventTitle}>{o.summary || t.agenda.untitled}</span>
        {time && (
          <span className={s.eventLine}>
            {seg.lanes > 1
              ? timeLabel(new Date(o.start), zone)
              : timeRange(new Date(o.start), new Date(o.end), zone)}
          </span>
        )}
        {names && <span className={showNames ? s.eventNames : 'sr-only'}>{names}</span>}
        {place && <span className={showPlace ? s.eventLine : 'sr-only'}>{place}</span>}
        {lines > 0 && (
          <span className={s.eventNotes} style={{ WebkitLineClamp: lines } as CSSProperties}>
            {o.description}
          </span>
        )}
      </span>
    </EventPopover>
  );
}
