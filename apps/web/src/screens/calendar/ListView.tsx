import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { lastDayOf, listDays } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { useCalendarNames } from './EventName.tsx';
import { EventPopover } from './EventPopover.tsx';
import { exceptionKey, movedFrom } from './exceptions.ts';
import { ListDetail } from './ListDetail.tsx';
import s from './ListView.module.css';
import { spanOf } from './layout.ts';
import type { SeriesExceptionT } from './localRoutes.ts';
import { placeText } from './meeting.ts';
import { partsOf, peopleOf, type Shown } from './merge.ts';
import { tc, trc } from './moreStrings.ts';
import { useRecurrenceSupport, useSeriesExceptions } from './recurrenceQueries.ts';
import { NOW_LINE, stateOf } from './TimeGrid.tsx';
import { untilText } from './whenText.ts';
import {
  addDays,
  capitalize,
  dayLong,
  dayMonth,
  dayTitle,
  listText,
  parseIsoDay,
  sameDay,
  timeLabel,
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

/** From this width of the list, the event picked is open at its right; under it, in a popover. */
const PANE_FROM = 860;

function useWide(min: number) {
  const ref = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setWide(el.clientWidth >= min);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [min]);
  return { ref, wide };
}

/**
 * The next events, a day under the other, the free days left out; what runs over several days is once above them,
 * or on the day it begins.
 */
export function ListView({ days, now, zone, events }: Props) {
  const today = wall(now, zone).day;
  const { calendarOf } = useActions();
  const namesOf = useCalendarNames();
  const { ref, wide } = useWide(PANE_FROM);
  const [picked, setPicked] = useState<string | null>(null);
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

  /** The place of the "now" line among today's items: before the first timed one that has not begun. */
  const nowAt = (items: Occurrence[]): number => {
    const next = items.findIndex((e) => !e.allDay && new Date(e.start) > now);
    return next === -1 ? items.length : next;
  };

  // Until one is picked: the first that is not over, else the first of the list.
  const listed: Shown[] = [...busy.flatMap((d) => d.items), ...lasting];
  const selected =
    listed.find((e) => partsOf(e).some((part) => part.id === picked)) ??
    listed.find((e) => !e.allDay && new Date(e.end) > now) ??
    listed[0];
  const pick = (e: Occurrence) => (wide ? () => setPicked((partsOf(e)[0] ?? e).id) : undefined);
  const current = (e: Occurrence) => (wide && e === selected ? { selected: true as const } : {});

  const dayName = (day: Date): [string, string] => {
    const tomorrow = sameDay(day, addDays(today, 1));
    if (sameDay(day, today) || tomorrow)
      return [tomorrow ? capitalize(tc.tomorrow) : t.agenda.today, dayTitle(day)];
    return [capitalize(weekdayLong(day)), dayMonth(day)];
  };

  return (
    <section ref={ref} className={s.page} aria-label={tc.listLabel} data-wide={wide || undefined}>
      <div className={s.main}>
        {lasting.length > 0 && (
          <div className={s.running}>
            <h2 className="sr-only">{fromToday ? tc.running : tc.runningOn(dayMonth(from))}</h2>
            <ul className={s.runningItems}>
              {lasting.map((e) => (
                <li key={e.id}>
                  <EventPopover
                    segment={{ occurrence: e }}
                    className={s.banner}
                    style={cardVars(e, calendarOf(e.calendarId))}
                    onPick={pick(e)}
                    flags={{ card: true, ...stateOf(e, now, today), ...current(e) }}
                  >
                    <span className={s.bannerName}>
                      {e.summary || t.agenda.untitled} {untilText(spanOf(e, zone).last, from)}
                    </span>
                    <span className={s.bannerNames}>{namesOf(e)}</span>
                  </EventPopover>
                </li>
              ))}
            </ul>
          </div>
        )}
        {busy.length === 0 && lasting.length === 0 && <p className={s.empty}>{tc.listEmpty}</p>}
        {busy.map(({ day, items, gone }) => {
          const isToday = sameDay(day, today);
          const [name, under] = dayName(day);
          return (
            <section key={day.getTime()} className={s.block}>
              <div className={s.when}>
                <h2 className={s.dayName}>{name}</h2>
                <span className={s.under}>{under}</span>
              </div>
              <ul className={s.items}>
                {items.map((e, i) => (
                  <li key={e.id}>
                    {isToday && nowAt(items) === i && <NowRow now={now} zone={zone} />}
                    <EventPopover
                      segment={{ occurrence: e }}
                      className={s.row}
                      style={cardVars(e, calendarOf(e.calendarId)) as CSSProperties}
                      onPick={pick(e)}
                      flags={{ ...stateOf(e, now, today), ...current(e) }}
                    >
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
                        <span className={s.start}>
                          {c.allDay ? t.agenda.allDay : timeLabel(new Date(c.start), zone)}
                        </span>
                      </span>
                      <span className={s.name}>
                        <span className={s.title}>{c.summary || t.agenda.untitled}</span>
                        <span className={s.sub}>{trc.list.cancelled}</span>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {wide && selected && <ListDetail key={selected.id} occurrence={selected} now={now} />}
    </section>
  );
}

/** A line of the list: its hours, its title over where and with whom, and its calendars. */
function Row({ occurrence: e, from, note }: { occurrence: Shown; from: Date; note: string | null }) {
  const { zone } = useActions();
  const namesOf = useCalendarNames();
  const last = lastDayOf(e, zone);
  const people = peopleOf(e);
  const sub = [
    placeText(e),
    people.length > 0 && tc.withPeople(listText(people)),
    last && capitalize(untilText(last, from)),
    e.myStatus === 'NEEDS-ACTION' && tc.toAnswer,
  ]
    .filter(Boolean)
    .join(', ');
  const names = namesOf(e);
  return (
    <>
      <span className={s.time}>
        <span className={s.start}>{e.allDay ? t.agenda.allDay : timeLabel(new Date(e.start), zone)}</span>
        {!e.allDay && !last && <span className={s.end}>{timeLabel(new Date(e.end), zone)}</span>}
      </span>
      <span className={s.name}>
        <span className={s.title}>{e.summary || t.agenda.untitled}</span>
        {(sub || note) && (
          <span className={s.sub}>
            {sub}
            {sub && note && ', '}
            {note && <span>{note}</span>}
          </span>
        )}
      </span>
      {names && <span className={s.chip}>{names}</span>}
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
