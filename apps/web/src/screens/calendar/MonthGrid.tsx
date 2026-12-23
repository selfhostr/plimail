import type { CSSProperties } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { monthWeeks } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { BarName, CalendarNames, Dots } from './EventName.tsx';
import { EventPopover } from './EventPopover.tsx';
import { spanOf } from './layout.ts';
import s from './MonthGrid.module.css';
import { dotsOf, isMerged } from './merge.ts';
import g from './TimeGrid.module.css';
import { dayLong, dayNumber, rangeShort, sameDay, timeLabel, wall, weekdayShort } from './zone.ts';

/** The lines of a day: its bars, then its timed events; the others are behind « + n autres ». */
const SHOWN = 3;

type Props = {
  /** The days of the grid, whole weeks from a Monday. */
  days: Date[];
  /** The month the grid is about: the days outside it are dimmed. */
  month: Date;
  now: Date;
  events: Occurrence[];
  onOpenDay: (day: Date) => void;
};

const columns = (days: Date[]) => `repeat(${days.length}, minmax(0, 1fr))`;

/**
 * The month as whole weeks of day cells. What lasts is a bar over its days, cut at the end of the week; under the
 * bars, each day's first timed events. A click on a cell starts an event.
 */
export function MonthGrid({ days, month, now, events, onOpenDay }: Props) {
  const { zone, create, calendarOf } = useActions();
  const today = wall(now, zone).day;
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
        {monthWeeks(events, days, zone, SHOWN).map((week) => {
          const weekDays = week.days.map((d) => d.day);
          return (
            <div key={weekDays[0]?.getTime()} className={s.week} data-week>
              {week.bars.length > 0 && (
                <div className={s.bars}>
                  {week.bars.map((b) => {
                    const e = b.occurrence;
                    const { first, last } = spanOf(e, zone);
                    const over = e.allDay ? last.getTime() < today.getTime() : new Date(e.end) <= now;
                    return (
                      <EventPopover
                        key={e.id}
                        segment={{ occurrence: e }}
                        className={`${g.allDayEvent} ${s.bar}`}
                        style={{
                          ...cardVars(e, calendarOf(e.calendarId)),
                          gridColumn: `${b.col + 1} / span ${b.span}`,
                          gridRow: b.row + 1,
                        }}
                        dayDrag={{ weekRows: true, isLast: !b.continuesAfter }}
                        flags={{
                          card: true,
                          bar: true,
                          ...(over ? { past: true as const } : {}),
                          ...(e.myStatus === 'NEEDS-ACTION' ? { ask: true as const } : {}),
                          ...(b.continuesBefore ? { 'cut-start': true as const } : {}),
                          ...(b.continuesAfter ? { 'cut-end': true as const } : {}),
                        }}
                      >
                        <BarName
                          bar={b}
                          days={weekDays}
                          columns={columns}
                          lead={
                            !e.allDay &&
                            !b.continuesBefore && (
                              <span className={s.barTime}>{timeLabel(new Date(e.start), zone)} </span>
                            )
                          }
                        />
                        {last.getTime() > first.getTime() && (
                          <span className="sr-only">, {rangeShort(first, last)}</span>
                        )}
                      </EventPopover>
                    );
                  })}
                </div>
              )}
              {week.days.map(({ day: d, rows, timed, more }) => {
                const isToday = sameDay(d, today);
                return (
                  <div
                    key={d.getTime()}
                    className={s.cell}
                    data-outside={d.getUTCMonth() !== month.getUTCMonth() || undefined}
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
                    {rows > 0 && <div className={s.under} style={{ '--rows': rows } as CSSProperties} />}
                    {timed.map((e) => (
                      <EventPopover
                        key={e.id}
                        segment={{ occurrence: e }}
                        className={s.event}
                        style={{}}
                        dayDrag={{ weekRows: true, isLast: true }}
                      >
                        <Dots of={dotsOf(e)} />
                        <span className={s.time}>{timeLabel(new Date(e.start), zone)}</span>
                        <span className={s.name}>
                          {e.summary || t.agenda.untitled}
                          {isMerged(e) && <CalendarNames of={dotsOf(e)} />}
                        </span>
                      </EventPopover>
                    ))}
                    {more > 0 && (
                      <AriaButton className={s.more} onPress={() => onOpenDay(d)}>
                        {t.agenda.more(more)}
                      </AriaButton>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </section>
    </div>
  );
}
