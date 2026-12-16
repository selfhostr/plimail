import type { CSSProperties } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { eventColor } from './color.ts';
import { EventPopover } from './EventPopover.tsx';
import { exceptionKey, movedFrom } from './exceptions.ts';
import { Pin } from './icons.tsx';
import s from './ListView.module.css';
import type { SeriesExceptionT } from './localRoutes.ts';
import { eventsOn } from './MonthGrid.tsx';
import { tc, trc } from './moreStrings.ts';
import { useRecurrenceSupport, useSeriesExceptions } from './recurrenceQueries.ts';
import { dayLong, parseIsoDay, sameDay, timeLabel, timeRange, wall } from './zone.ts';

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
  // The exceptions of the series on show: the server lists the cancelled ones, which have no occurrence left.
  const support = useRecurrenceSupport();
  const seriesIds = [...new Set(events.filter((e) => e.isRecurring).map((e) => e.eventId))];
  const exceptions = useSeriesExceptions(seriesIds, support.exceptions);
  const byKey = new Map<string, SeriesExceptionT>();
  const cancelled: (SeriesExceptionT & { eventId: string; day: Date })[] = [];
  for (const [eventId, list] of exceptions) {
    for (const e of list) {
      byKey.set(exceptionKey(eventId, e.recurrenceId), e);
      if (e.kind !== 'cancelled') continue;
      const day = e.allDay ? parseIsoDay(e.start) : wall(new Date(e.start), zone).day;
      if (day) cancelled.push({ ...e, eventId, day });
    }
  }
  const groups = days
    .map((day) => ({
      day,
      items: eventsOn(events, day, zone),
      gone: cancelled.filter((c) => sameDay(c.day, day)),
    }))
    .filter((g) => g.items.length > 0 || g.gone.length > 0);

  /** What makes an occurrence an exception: the server's word, else the slot its id says it left. */
  const noteOf = (e: Occurrence): string | null => {
    const said = byKey.get(exceptionKey(e.eventId, e.recurrenceId));
    const from = said?.kind === 'moved' || !said ? movedFrom(e) : null;
    const slot = said && said.kind !== 'cancelled' ? new Date(said.start) : from;
    if (said?.kind === 'edited' && !from) return trc.list.edited;
    if (!slot) return said ? trc.list.edited : null;
    const prior = e.allDay
      ? dayLong(wall(slot, 'UTC').day)
      : `${dayLong(wall(slot, zone).day)}, ${timeLabel(slot, zone)}`;
    return trc.list.moved(prior);
  };

  return (
    <section className={s.page} aria-label={tc.listLabel}>
      {groups.length === 0 ? (
        <p className={s.empty}>{tc.listEmpty}</p>
      ) : (
        groups.map(({ day, items, gone }) => (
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
                    style={{ '--dot': eventColor(e, byCalendar.get(e.calendarId)) } as CSSProperties}
                  >
                    <span aria-hidden="true" className={s.dot} />
                    <span className={s.time}>
                      {e.allDay ? t.agenda.allDay : timeRange(new Date(e.start), new Date(e.end), zone)}
                    </span>
                    <span className={s.name}>{e.summary || t.agenda.untitled}</span>
                    {noteOf(e) && <span className={s.exception}>{noteOf(e)}</span>}
                    {e.location && (
                      <span className={s.location}>
                        <Pin />
                        <span>{e.location}</span>
                      </span>
                    )}
                  </EventPopover>
                </li>
              ))}
              {gone.map((c) => (
                <li key={`${c.eventId}-${c.recurrenceId}`} className={s.item}>
                  <div className={s.row} data-gone>
                    <span aria-hidden="true" className={s.dot} />
                    <span className={s.time}>
                      {c.allDay ? t.agenda.allDay : timeRange(new Date(c.start), new Date(c.end), zone)}
                    </span>
                    <span className={s.name}>{c.summary || t.agenda.untitled}</span>
                    <span className={s.exception}>{trc.list.cancelled}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
