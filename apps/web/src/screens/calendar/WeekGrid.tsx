import { type CSSProperties, useLayoutEffect, useRef } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { EventPopover } from './EventPopover.tsx';
import { Pin } from './icons.tsx';
import { allDaySpan, daySegments } from './layout.ts';
import s from './WeekGrid.module.css';
import {
  addDays,
  dayLong,
  dayNumber,
  hourLabel,
  sameDay,
  timeLabel,
  timeRange,
  wall,
  weekdayShort,
} from './zone.ts';

const FIRST_HOUR = 8;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

type Props = {
  monday: Date;
  now: Date;
  zone: string;
  events: Occurrence[];
  calendars: Calendar[];
};

/** The week as seven day columns over a one-hour grid (1 px a minute), scrolled to the morning. */
/** The current-time line, which « Aujourd'hui » brings into view when the week is already this one. */
export const NOW_LINE = 'agenda-now';

export function WeekGrid({ monday, now, zone, events, calendars }: Props) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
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
      <div className={s.head}>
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
        <div className={s.allDay}>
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
                    zone={zone}
                    className={s.allDayEvent}
                    style={{}}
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
        <div className={s.body}>
          <div className={s.hours} aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} className={s.hour}>
                {h === 0 ? '' : hourLabel(h)}
              </span>
            ))}
          </div>
          {days.map((d) => (
            <div key={d.getTime()} className={s.column} data-weekend={d.getUTCDay() % 6 === 0 || undefined}>
              {daySegments(events, d, zone).map((seg) => {
                const o = seg.occurrence;
                const height = Math.max(seg.end - seg.start - 4, 18);
                const style: CSSProperties = {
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
                    zone={zone}
                    className={s.event}
                    style={style}
                  >
                    <span className={s.eventTitle}>{o.summary || t.agenda.untitled}</span>
                    <span className={s.eventTime}>{timeRange(new Date(o.start), new Date(o.end), zone)}</span>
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
          ))}
          {todayIndex >= 0 && (
            <div
              id={NOW_LINE}
              role="img"
              aria-label={t.agenda.now(timeLabel(now, zone))}
              className={s.now}
              style={{ top: today.minutes }}
            >
              <div className={s.nowLine} style={{ marginLeft: `calc((100% / 7) * ${todayIndex})` }}>
                <span className={s.nowDot} />
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
