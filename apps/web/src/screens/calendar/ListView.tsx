import type { CSSProperties } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { EventPopover } from './EventPopover.tsx';
import { Pin } from './icons.tsx';
import s from './ListView.module.css';
import { eventsOn } from './MonthGrid.tsx';
import { tc } from './moreStrings.ts';
import { dayLong, sameDay, timeRange, wall } from './zone.ts';

type Props = {
  days: Date[];
  now: Date;
  zone: string;
  events: Occurrence[];
  calendars: Calendar[];
};

/** The next events, grouped by day; the days without events are left out. */
export function ListView({ days, now, zone, events, calendars }: Props) {
  const byCalendar = new Map(calendars.map((c) => [c.id, c]));
  const today = wall(now, zone).day;
  const groups = days
    .map((day) => ({ day, items: eventsOn(events, day, zone) }))
    .filter((g) => g.items.length > 0);

  return (
    <section className={s.page} aria-label={tc.listLabel}>
      {groups.length === 0 ? (
        <p className={s.empty}>{tc.listEmpty}</p>
      ) : (
        groups.map(({ day, items }) => (
          <div key={day.getTime()} className={s.group}>
            <h2 className={s.day} data-today={sameDay(day, today) || undefined}>
              {dayLong(day)}
            </h2>
            <ul className={s.items}>
              {items.map((e) => (
                <li key={`${e.id}-${day.getTime()}`} className={s.item}>
                  <EventPopover
                    segment={{ occurrence: e }}
                    calendar={byCalendar.get(e.calendarId)}
                    className={s.row}
                    style={{ '--dot': byCalendar.get(e.calendarId)?.color } as CSSProperties}
                  >
                    <span aria-hidden="true" className={s.dot} />
                    <span className={s.time}>
                      {e.allDay ? t.agenda.allDay : timeRange(new Date(e.start), new Date(e.end), zone)}
                    </span>
                    <span className={s.name}>{e.summary || t.agenda.untitled}</span>
                    {e.location && (
                      <span className={s.location}>
                        <Pin />
                        <span>{e.location}</span>
                      </span>
                    )}
                  </EventPopover>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
