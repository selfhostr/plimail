import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { calendarRows, type DayBar } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { EventPopover } from './EventPopover.tsx';
import { Next, Prev } from './icons.tsx';
import { spanOf } from './layout.ts';
import s from './TimeGrid.module.css';
import { stateOf } from './TimeGrid.tsx';
import { untilText } from './whenText.ts';
import { timeLabel, wall } from './zone.ts';

type Props = {
  days: Date[];
  now: Date;
  zone: string;
  events: Occurrence[];
  calendars: readonly string[];
};

/**
 * Above the hours, what lasts the day or more: a row per calendar, its name and colour at the left, more rows
 * where its events overlap. Nothing is joined across calendars; one with nothing this week has no row.
 */
export function WeekRows({ days, now, zone, events, calendars }: Props) {
  const { calendarOf } = useActions();
  const groups = calendarRows(events, days, calendars, zone);
  if (groups.length === 0) return <div className={s.allDay} data-empty />;
  let above = 0;
  return (
    <div className={`${s.columns} ${s.allDay}`} data-all-day>
      {groups.map(({ calendarId, bars, rows }) => {
        const top = above + 1;
        above += rows;
        const calendar = calendarOf(calendarId);
        const name = calendar?.displayName ?? calendar?.name ?? '';
        return (
          <fieldset key={calendarId} className={s.calendarRows}>
            <legend className="sr-only">{name}</legend>
            <span aria-hidden="true" className={s.calendarName} style={{ gridRow: `${top} / span 1` }}>
              <span className={s.calendarDot} style={{ background: calendar?.color }} />
              <span className={s.calendarLabel}>{name}</span>
            </span>
            {bars.map((b) => (
              <Bar key={b.occurrence.id} bar={b} row={top + b.row} days={days} now={now} zone={zone} />
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}

function Bar({
  bar: b,
  row,
  days,
  now,
  zone,
}: {
  bar: DayBar;
  row: number;
  days: Date[];
  now: Date;
  zone: string;
}) {
  const { calendarOf } = useActions();
  const e = b.occurrence;
  return (
    <EventPopover
      segment={{ occurrence: e }}
      className={s.allDayEvent}
      style={{
        ...cardVars(e, calendarOf(e.calendarId)),
        gridColumn: `${b.col + 2} / span ${b.span}`,
        gridRow: row,
      }}
      dayDrag={{ weekRows: false, isLast: !b.continuesAfter }}
      flags={{
        card: true,
        bar: true,
        ...stateOf(e, now, wall(now, zone).day),
        ...(b.continuesBefore ? { 'cut-start': true as const } : {}),
        ...(b.continuesAfter ? { 'cut-end': true as const } : {}),
      }}
    >
      {b.continuesBefore && <Prev size={14} />}
      <span className={s.barTitle}>
        {!e.allDay && !b.continuesBefore && `${timeLabel(new Date(e.start), zone)} `}
        {e.summary || t.agenda.untitled}
      </span>
      {b.continuesAfter && (
        <>
          <span className={s.barUntil}>{untilText(spanOf(e, zone).last, days[0] as Date)}</span>
          <Next size={14} />
        </>
      )}
    </EventPopover>
  );
}
