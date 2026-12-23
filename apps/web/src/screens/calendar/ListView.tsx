import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { lastDayOf, listDays } from './agendaViews.ts';
import { eventColor } from './color.ts';
import { CalendarNames, Dots } from './EventName.tsx';
import { EventPopover } from './EventPopover.tsx';
import { exceptionKey, movedFrom } from './exceptions.ts';
import s from './ListView.module.css';
import { allDaySpan, spanOf } from './layout.ts';
import type { SeriesExceptionT } from './localRoutes.ts';
import { placeText } from './meeting.ts';
import { dotsOf, partsOf, peopleOf, type Shown } from './merge.ts';
import { tc, trc } from './moreStrings.ts';
import { useRecurrenceSupport, useSeriesExceptions } from './recurrenceQueries.ts';
import { NOW_LINE } from './TimeGrid.tsx';
import { untilText } from './whenText.ts';
import {
  addDays,
  dayLong,
  dayMonth,
  dayNumber,
  dayTitle,
  monthName,
  parseIsoDay,
  sameDay,
  timeLabel,
  timeRange,
  wall,
  weekdayLong,
} from './zone.ts';

type Props = {
  /** The days of the list, from the first one it shows. */
  days: Date[];
  now: Date;
  zone: string;
  events: Occurrence[];
};

type Cancelled = SeriesExceptionT & { eventId: string; day: Date };

/**
 * The next events as a table over the whole width, a day under the other: what runs over several days is once in the
 * strip above, or on the day it begins; the free days are left out.
 */
export function ListView({ days, now, zone, events }: Props) {
  const today = wall(now, zone).day;
  // The exceptions of the series on show: the server lists the cancelled ones, which have no occurrence left.
  const support = useRecurrenceSupport();
  const seriesIds = [
    ...new Set(
      events
        .flatMap(partsOf)
        .filter((e) => e.isRecurring)
        .map((e) => e.eventId),
    ),
  ];
  const exceptions = useSeriesExceptions(seriesIds, support.exceptions);
  const byKey = new Map<string, SeriesExceptionT>();
  const cancelled: Cancelled[] = [];
  for (const [eventId, list] of exceptions) {
    for (const e of list) {
      byKey.set(exceptionKey(eventId, e.recurrenceId), e);
      if (e.kind !== 'cancelled') continue;
      const day = e.allDay ? parseIsoDay(e.start) : wall(new Date(e.start), zone).day;
      if (day) cancelled.push({ ...e, eventId, day });
    }
  }
  const { running, byDay } = listDays(events, days, zone);
  const from = days[0] as Date;
  const fromToday = sameDay(from, today);
  // From today on, a night that ended this morning is not under way any more.
  const lasting = running.filter((e) => e.allDay || !fromToday || new Date(e.end) > now);
  const busy = days
    .map((day) => ({
      day,
      items: byDay.get(day.getTime()) ?? [],
      gone: cancelled.filter((c) => sameDay(c.day, day)),
    }))
    .filter((d) => d.items.length > 0 || d.gone.length > 0);

  /** What makes an occurrence an exception: the server's word, else the slot its id says it left. */
  const exceptionNote = (e: Occurrence): string | null => {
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

  /** Of a group, only what holds for all its events. */
  const noteOf = (o: Shown): string | null => {
    const notes = partsOf(o).map(exceptionNote);
    return notes.every((note) => note === notes[0]) ? (notes[0] ?? null) : null;
  };

  const stateOf = (e: Occurrence): Record<string, true> => ({
    ...((e.allDay ? allDaySpan(e).last.getTime() < today.getTime() : new Date(e.end) <= now)
      ? { past: true as const }
      : {}),
    ...(e.myStatus === 'NEEDS-ACTION' ? { ask: true as const } : {}),
  });

  /** The place of the "now" line among today's items: before the first timed one that has not begun. */
  const nowAt = (items: Occurrence[]): number => {
    const next = items.findIndex((e) => !e.allDay && new Date(e.start) > now);
    return next === -1 ? items.length : next;
  };

  return (
    <section className={s.page} aria-label={tc.listLabel}>
      {lasting.length > 0 && (
        <div className={s.running}>
          <h2 className={s.runningTitle}>{fromToday ? tc.running : tc.runningOn(dayMonth(from))}</h2>
          <ul className={s.runningItems}>
            {lasting.map((e) => {
              const { first, last } = spanOf(e, zone);
              const until = untilText(last, from);
              return (
                <li key={e.id} className={s.runningItem}>
                  <EventPopover
                    segment={{ occurrence: e }}
                    className={s.chip}
                    style={{}}
                    flags={{ card: true, bar: true, ...stateOf(e) }}
                  >
                    <Dots of={dotsOf(e)} />
                    <span className={s.chipName}>{e.summary || t.agenda.untitled}</span>
                    <span className={s.chipWhen}>
                      {first.getTime() < from.getTime() ? until : tc.fromTo(dayMonth(first), dayMonth(last))}
                    </span>
                    <CalendarNames of={dotsOf(e)} />
                  </EventPopover>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {busy.length === 0 && lasting.length === 0 && <p className={s.empty}>{tc.listEmpty}</p>}
      {busy.map(({ day, items, gone }, index) => {
        const isToday = sameDay(day, today);
        const before = busy[index - 1]?.day ?? from;
        // The month is in the page's title; it is said again where the list enters another.
        const under = isToday
          ? t.agenda.today.toLocaleLowerCase()
          : sameDay(day, addDays(today, 1))
            ? tc.tomorrow
            : day.getUTCMonth() !== before.getUTCMonth()
              ? monthName(day)
              : null;
        return (
          <section key={day.getTime()} className={s.block}>
            <div className={s.when}>
              <h2 className="sr-only">{dayTitle(day)}</h2>
              <span aria-hidden="true" className={s.number} data-today={isToday || undefined}>
                {dayNumber(day)}
              </span>
              <span className={s.weekday}>
                <span aria-hidden="true">{weekdayLong(day)}</span>
                {under && <span className={s.under}>{under}</span>}
              </span>
            </div>
            <ul className={s.items}>
              {items.map((e, i) => (
                <li key={e.id}>
                  {isToday && nowAt(items) === i && <NowRow now={now} zone={zone} />}
                  <EventPopover segment={{ occurrence: e }} className={s.row} style={{}} flags={stateOf(e)}>
                    <Row occurrence={e} from={from} note={noteOf(e)} />
                  </EventPopover>
                </li>
              ))}
              {isToday && nowAt(items) === items.length && (
                <li>
                  <NowRow now={now} zone={zone} />
                </li>
              )}
              {gone.map((c) => (
                <li key={`${c.eventId}-${c.recurrenceId}`}>
                  <div className={s.row} data-gone>
                    <span className={s.time}>
                      {c.allDay ? tc.wholeDay : timeLabel(new Date(c.start), zone)}
                    </span>
                    <span aria-hidden="true" className={s.mark} />
                    <span className={s.name}>
                      <span className={s.title}>{c.summary || t.agenda.untitled}</span>
                      <span className={s.tag}>{trc.list.cancelled}</span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </section>
  );
}

/** A line of the table: the hours, the colours of its calendars, the title, the place, the people, the calendars. */
function Row({ occurrence: e, from, note }: { occurrence: Shown; from: Date; note: string | null }) {
  const { zone, calendarOf } = useActions();
  const dots = dotsOf(e);
  const colours = dots.map((o) => eventColor(o, calendarOf(o.calendarId)) ?? 'var(--c-ink-2)');
  const step = 100 / colours.length;
  const last = lastDayOf(e, zone);
  const calendars = dots.map((o) => calendarOf(o.calendarId)).map((c) => c?.displayName ?? c?.name);
  return (
    <>
      <span className={s.time}>
        {e.allDay
          ? tc.wholeDay
          : last
            ? timeLabel(new Date(e.start), zone)
            : timeRange(new Date(e.start), new Date(e.end), zone)}
      </span>
      <span
        aria-hidden="true"
        className={s.mark}
        style={{
          background: `linear-gradient(${colours.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(', ')})`,
        }}
      />
      <span className={s.name}>
        <span className={s.title}>{e.summary || t.agenda.untitled}</span>
        {last && <span className={s.until}>{untilText(last, from)}</span>}
        {e.myStatus === 'NEEDS-ACTION' && <span className={s.tag}>{tc.toAnswer}</span>}
        {note && <span className={s.tag}>{note}</span>}
      </span>
      <span className={s.place}>{placeText(e)}</span>
      <span className={s.people}>{peopleOf(e)}</span>
      <span className={s.calendars}>{calendars.filter(Boolean).join(', ')}</span>
    </>
  );
}

/** The current-time line between the events of today. */
function NowRow({ now, zone }: { now: Date; zone: string }) {
  return (
    <div
      id={NOW_LINE}
      role="img"
      aria-label={t.agenda.now(timeLabel(now, zone))}
      className={s.now}
      data-noprint
    >
      <span aria-hidden="true" className={s.nowTime}>
        {timeLabel(now, zone)}
      </span>
      <span aria-hidden="true" className={s.nowLine} />
    </div>
  );
}
