import type { CSSProperties, ReactNode } from 'react';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import type { DayBar } from './agendaViews.ts';
import { eventColor } from './color.ts';
import s from './EventName.module.css';
import { dotRuns, dotsOf, isMerged, type Shown } from './merge.ts';
import { tc } from './moreStrings.ts';

const DOTS = 4;

/** A dot for each calendar, in the colour of its event; past four, how many more. */
export function Dots({ of }: { of: readonly Occurrence[] }) {
  const { calendarOf } = useActions();
  return (
    <span aria-hidden="true" className={s.dots} data-dots>
      {of.slice(0, DOTS).map((o) => (
        <span
          key={o.calendarId}
          className={s.dot}
          style={{ '--dot': eventColor(o, calendarOf(o.calendarId)) } as CSSProperties}
        />
      ))}
      {of.length > DOTS && <span className={s.plus}>+{of.length - DOTS}</span>}
    </span>
  );
}

/** What the dots say, for a screen reader: the calendars by name. */
export function CalendarNames({ of }: { of: readonly Occurrence[] }) {
  const { calendarOf } = useActions();
  const names = of.map((o) => calendarOf(o.calendarId)).map((c) => c?.displayName ?? c?.name);
  return <span className="sr-only">, {tc.same.calendars(names.filter(Boolean).join(', '))}</span>;
}

/** The title of an event; when it stands for several, after the dots of their calendars (`day`: that day's). */
export function EventName({ occurrence: o, day }: { occurrence: Shown; day?: Date }) {
  const title = o.summary || t.agenda.untitled;
  if (!isMerged(o)) return title;
  const dots = dotsOf(o, day);
  return (
    <>
      <Dots of={dots} />
      {title}
      <CalendarNames of={dots} />
    </>
  );
}

/**
 * The face of a bar over days: its dot, and its title. One that stands for several events shows its dots again wherever the calendars
 * that hold it change, at the start of that day. `columns`: the widths of the bar's days.
 */
export function BarName({
  bar,
  days,
  columns,
  lead,
  until,
}: {
  bar: DayBar;
  /** The days of the grid the bar is laid over. */
  days: readonly Date[];
  columns: (days: Date[]) => string;
  lead?: ReactNode;
  /** After the title, when the bar is cut: the day it ends. */
  until?: string | false;
}) {
  const o = bar.occurrence;
  const title = o.summary || t.agenda.untitled;
  const end = until && <span className={s.until}>{until}</span>;
  if (!isMerged(o))
    return (
      <>
        <Dots of={[o]} />
        {lead}
        {title}
        {end}
      </>
    );
  const on = days.slice(bar.col, bar.col + bar.span);
  const runs = dotRuns(o, on);
  // The day it ends goes where there is room for it: after the dots of the longest stretch.
  const widest = runs.reduce((best, run, i) => (run.span > (runs[best]?.span ?? 0) ? i : best), 0);
  return (
    <span className={s.runs} style={{ gridTemplateColumns: columns(on) }}>
      {runs.map((run, i) => (
        <span key={run.col} className={s.run} style={{ gridColumn: `${run.col + 1} / span ${run.span}` }}>
          <Dots of={run.dots} />
          {i === 0 && (
            <span className={s.title}>
              {lead}
              {title}
              <CalendarNames of={dotsOf(o)} />
            </span>
          )}
          {i === widest && end}
        </span>
      ))}
    </span>
  );
}
