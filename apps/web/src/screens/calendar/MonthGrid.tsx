import type { CSSProperties } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import type { Calendar, Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { calendarColor } from './color.ts';
import { EventPopover } from './EventPopover.tsx';
import { allDaySpan } from './layout.ts';
import s from './MonthGrid.module.css';
import { addDays, dayLong, dayNumber, sameDay, timeLabel, wall, weekdayShort } from './zone.ts';

const SHOWN = 3;

type Props = {
  /** The days of the grid, whole weeks from a Monday. */
  days: Date[];
  /** The month the grid is about: the days outside it are dimmed. */
  month: Date;
  now: Date;
  events: Occurrence[];
  calendars: Calendar[];
  onOpenDay: (day: Date) => void;
};

/** The last day an occurrence covers (an end at midnight sharp belongs to the day before). */
function lastDayOf(e: Occurrence, zone: string): Date {
  if (e.allDay) return allDaySpan(e).last;
  const start = wall(new Date(e.start), zone).day;
  const end = wall(new Date(e.end), zone);
  return end.minutes === 0 && end.day.getTime() > start.getTime() ? addDays(end.day, -1) : end.day;
}

/** The events of a day: the all-day ones first, then the timed ones by start. */
export function eventsOn(events: Occurrence[], day: Date, zone: string): Occurrence[] {
  const on = events.filter((e) => {
    if (e.allDay) {
      const { first, last } = allDaySpan(e);
      return day.getTime() >= first.getTime() && day.getTime() <= last.getTime();
    }
    const start = wall(new Date(e.start), zone).day;
    const end = wall(new Date(e.end), zone);
    const lastDay = end.minutes === 0 && end.day.getTime() > start.getTime() ? addDays(end.day, -1) : end.day;
    return day.getTime() >= start.getTime() && day.getTime() <= lastDay.getTime();
  });
  return on.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
}

/** The month as whole weeks of day cells, each with its first events; a click on a cell starts an event. */
export function MonthGrid({ days, month, now, events, calendars, onOpenDay }: Props) {
  const { zone, create } = useActions();
  const today = wall(now, zone).day;
  const byCalendar = new Map(calendars.map((c) => [c.id, c]));
  return (
    <div className={s.page}>
      <div className={s.head}>
        {days.slice(0, 7).map((d) => (
          <span key={d.getTime()} className={s.dow}>
            {weekdayShort(d)}
          </span>
        ))}
      </div>
      <section
        className={s.grid}
        aria-label={t.agenda.gridMonth}
        data-print-month
        style={{ gridTemplateRows: `repeat(${days.length / 7}, minmax(0, 1fr))` }}
      >
        {days.map((d) => {
          const here = eventsOn(events, d, zone);
          const outside = d.getUTCMonth() !== month.getUTCMonth();
          const isToday = sameDay(d, today);
          return (
            <div
              key={d.getTime()}
              className={s.cell}
              data-outside={outside || undefined}
              data-weekend={d.getUTCDay() % 6 === 0 || undefined}
            >
              {/* Behind the content: a click on the empty part of the cell starts an event there. */}
              <AriaButton
                className={s.fill}
                aria-label={t.agenda.newOn(dayLong(d))}
                excludeFromTabOrder
                onPress={() => create({ day: d, start: 9 * 60, end: 10 * 60 })}
              />
              <AriaButton
                className={s.number}
                data-today={isToday || undefined}
                aria-label={t.agenda.openDay(dayLong(d))}
                aria-current={isToday ? 'date' : undefined}
                onPress={() => onOpenDay(d)}
              >
                {dayNumber(d)}
              </AriaButton>
              {here.slice(0, SHOWN).map((e) => (
                <EventPopover
                  key={e.id}
                  segment={{ occurrence: e }}
                  calendar={byCalendar.get(e.calendarId)}
                  className={s.event}
                  style={{ '--dot': calendarColor(byCalendar.get(e.calendarId)) } as CSSProperties}
                  dayDrag={{ weekRows: true, isLast: sameDay(lastDayOf(e, zone), d) }}
                >
                  <span aria-hidden="true" className={s.dot} />
                  {!e.allDay && <span className={s.time}>{timeLabel(new Date(e.start), zone)}</span>}
                  <span className={s.name}>{e.summary || t.agenda.untitled}</span>
                </EventPopover>
              ))}
              {here.length > SHOWN && (
                <AriaButton className={s.more} onPress={() => onOpenDay(d)}>
                  {t.agenda.more(here.length - SHOWN)}
                </AriaButton>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
