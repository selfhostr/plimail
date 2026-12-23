import type { CSSProperties } from 'react';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { listBlocks, weekGroups } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { DayBars } from './DayBars.tsx';
import { EventName } from './EventName.tsx';
import { EventPopover } from './EventPopover.tsx';
import { exceptionKey, movedFrom } from './exceptions.ts';
import s from './ListView.module.css';
import { allDaySpan, occurrencesByDay } from './layout.ts';
import type { SeriesExceptionT } from './localRoutes.ts';
import { partsOf, type Shown } from './merge.ts';
import { tc, trc } from './moreStrings.ts';
import { useRecurrenceSupport, useSeriesExceptions } from './recurrenceQueries.ts';
import { NOW_LINE } from './TimeGrid.tsx';
import {
  addDays,
  dayLong,
  dayTitle,
  isoDay,
  parseIsoDay,
  rangeShort,
  sameDay,
  timeLabel,
  wall,
  weekdayDay,
} from './zone.ts';

type Props = {
  /** Whole weeks of days: the one that holds `anchor` from its first day, then on. */
  days: Date[];
  /** The first day the list shows; the days of its week before it only count in the week's bars. */
  anchor: Date;
  firstDay: number;
  now: Date;
  zone: string;
  events: Occurrence[];
  /** A day of the bars that the list does not show (it is behind the anchor): the list moves there. */
  onGo: (day: Date) => void;
};

type Cancelled = SeriesExceptionT & { eventId: string; day: Date };

const dayId = (day: Date) => `agenda-day-${isoDay(day)}`;

/** The next events week by week: a band with the load of the seven days, then the days, the free ones dashed. */
export function ListView({ days, anchor, firstDay, now, zone, events, onGo }: Props) {
  const { calendarOf } = useActions();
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
  const byDay = occurrencesByDay(events, days, zone);
  const dayOf = (day: Date) => ({
    day,
    items: byDay.get(day.getTime()) ?? [],
    gone: cancelled.filter((c) => sameDay(c.day, day)),
  });
  const weeks = weekGroups(days, firstDay)
    .map((week) => ({
      week,
      counts: week.map((d) => byDay.get(d.getTime())?.length ?? 0),
      blocks: listBlocks(week, anchor, (day) => {
        const g = dayOf(day);
        return g.items.length > 0 || g.gone.length > 0 ? g : null;
      }),
    }))
    .filter((w) => w.blocks.length > 0);
  // The weeks after the last one that holds anything are left out: a month of empty bands says nothing.
  const lastBusy = weeks.findLastIndex((w) => w.blocks.some((b) => b.kind === 'day'));
  weeks.length = lastBusy + 1;
  const anything = lastBusy >= 0;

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

  const pick = (day: Date) => {
    const target = document.getElementById(dayId(day));
    if (target) target.scrollIntoView({ block: 'start' });
    else onGo(day);
  };

  /** The place of the "now" line among today's items: before the first timed one that has not begun. */
  const nowAt = (items: Occurrence[]): number => {
    const next = items.findIndex((e) => !e.allDay && new Date(e.start) > now);
    return next === -1 ? items.length : next;
  };

  const rangeLabel = (week: Date[]) => rangeShort(week[0] as Date, week[week.length - 1] as Date);

  return (
    <section className={s.page} aria-label={tc.listLabel}>
      {!anything ? (
        <p className={s.empty}>{tc.listEmpty}</p>
      ) : (
        <div className={s.weeks}>
          {weeks.map(({ week, counts, blocks }) => (
            <section key={week[0]?.getTime()} className={s.week} aria-label={rangeLabel(week)}>
              <div className={s.band}>
                <div className={s.bandTitle}>
                  <span className={s.bandRange}>{rangeLabel(week)}</span>
                  <span className={s.bandFree}>{tc.weekFree(counts.filter((n) => n === 0).length)}</span>
                </div>
                <div className={s.bandBars}>
                  <DayBars days={week} counts={counts} today={today} onPick={pick} variant="band" />
                </div>
              </div>
              {blocks.map((block) =>
                block.kind === 'free' ? (
                  <section
                    key={block.days[0]?.getTime()}
                    id={dayId(block.days[0] as Date)}
                    className={s.block}
                  >
                    <div className={s.when}>
                      <h2 className={s.day}>{dayTitle(block.days[0] as Date)}</h2>
                    </div>
                    <div className={s.free}>
                      <span className={s.freeName}>
                        {block.days.length === 1 ? tc.freeDay : tc.freeDays(block.days.length)}
                      </span>
                      {block.days.length > 1 && (
                        <span className={s.freeRange}>
                          {weekdayDay(block.days[0] as Date)} –{' '}
                          {weekdayDay(block.days[block.days.length - 1] as Date)}
                        </span>
                      )}
                    </div>
                  </section>
                ) : (
                  <section key={block.day.getTime()} id={dayId(block.day)} className={s.block}>
                    <div className={s.when}>
                      <h2 className={s.day}>{dayTitle(block.day)}</h2>
                      {sameDay(block.day, today) && <span className={s.today}>{t.agenda.today}</span>}
                      {sameDay(block.day, addDays(today, 1)) && <span className={s.note}>{tc.tomorrow}</span>}
                    </div>
                    <ul className={s.items}>
                      {block.item.items.map((e, i) => {
                        const note = noteOf(e);
                        const over = e.allDay
                          ? allDaySpan(e).last.getTime() < today.getTime()
                          : new Date(e.end) <= now;
                        const place = [e.location, e.myStatus === 'NEEDS-ACTION' ? tc.toAnswer : null]
                          .filter(Boolean)
                          .join(', ');
                        return (
                          <li key={`${e.id}-${block.day.getTime()}`} className={s.item}>
                            {sameDay(block.day, today) && nowAt(block.item.items) === i && (
                              <NowRow now={now} zone={zone} />
                            )}
                            <EventPopover
                              segment={{ occurrence: e }}
                              className={s.card}
                              style={cardVars(e, calendarOf(e.calendarId)) as CSSProperties}
                              flags={{
                                card: true,
                                ...(over ? { past: true as const } : {}),
                                ...(e.myStatus === 'NEEDS-ACTION' ? { ask: true as const } : {}),
                              }}
                            >
                              <span className={s.cardMain}>
                                <span className={s.name}>
                                  <EventName occurrence={e} day={block.day} />
                                  {note && <span className={s.exception}>{note}</span>}
                                </span>
                                {place && <span className={s.place}>{place}</span>}
                              </span>
                              <span className={s.times}>
                                {e.allDay ? (
                                  <span className={s.start}>{tc.wholeDay}</span>
                                ) : (
                                  <>
                                    <span className={s.start}>{timeLabel(new Date(e.start), zone)}</span>
                                    <span className={s.end}>{timeLabel(new Date(e.end), zone)}</span>
                                  </>
                                )}
                              </span>
                            </EventPopover>
                          </li>
                        );
                      })}
                      {sameDay(block.day, today) && nowAt(block.item.items) === block.item.items.length && (
                        <li className={s.item}>
                          <NowRow now={now} zone={zone} />
                        </li>
                      )}
                      {block.item.gone.map((c) => (
                        <li key={`${c.eventId}-${c.recurrenceId}`} className={s.item}>
                          <div className={s.card} data-gone>
                            <span className={s.cardMain}>
                              <span className={s.name}>
                                {c.summary || t.agenda.untitled}
                                <span className={s.exception}>{trc.list.cancelled}</span>
                              </span>
                            </span>
                            <span className={s.times}>
                              <span className={s.start}>
                                {c.allDay ? tc.wholeDay : timeLabel(new Date(c.start), zone)}
                              </span>
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                ),
              )}
            </section>
          ))}
        </div>
      )}
    </section>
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
      <span aria-hidden="true" className={s.nowPill}>
        {timeLabel(now, zone)}
      </span>
      <span aria-hidden="true" className={s.nowLine} />
      <span aria-hidden="true" className={s.nowDot} />
    </div>
  );
}
