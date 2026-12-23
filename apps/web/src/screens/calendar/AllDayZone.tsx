import { type CSSProperties, useRef, useState } from 'react';
import { Dialog, Heading, Popover } from 'react-aria-components';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { barsOn, columnWidths, type DayBar } from './agendaViews.ts';
import { cardVars } from './color.ts';
import { useDialogFocus } from './dialogFocus.ts';
import { EventDetails } from './EventDetails.tsx';
import { BarName, CalendarNames, Dots } from './EventName.tsx';
import p from './EventPopover.module.css';
import { EventPopover } from './EventPopover.tsx';
import type { Edges } from './edges.ts';
import { allDaySpan } from './layout.ts';
import { dotsOf } from './merge.ts';
import { tc } from './moreStrings.ts';
import s from './TimeGrid.module.css';
import { untilText } from './whenText.ts';
import { dayLong } from './zone.ts';

/** The rows shown while the zone is folded, and the height it keeps from a week to the next. */
const ROWS = 2;

/**
 * The all-day events above the hours. Two rows whatever the week holds, so that the hours do not move from one
 * week to the next; the rest is behind « + n » on its day, or unfolded by the arrow. With no event, a thin line.
 */
export function AllDayZone({
  bars,
  days,
  edges,
  style,
  stateOf,
}: {
  bars: DayBar[];
  days: Date[];
  edges: Edges;
  /** The columns of the grid. */
  style: CSSProperties;
  stateOf: (o: Occurrence) => Record<string, true>;
}) {
  const { calendarOf } = useActions();
  if (bars.length === 0) return <div className={s.allDay} data-empty />;
  const over = bars.some((b) => b.row >= ROWS);
  const unfolded = over && edges.open.allDay;
  const reveal = () => edges.set('allDay', true);
  return (
    <div className={s.allDay} style={style} data-all-day>
      {over ? (
        <button
          type="button"
          className={s.allDayLabel}
          aria-expanded={unfolded}
          title={unfolded ? tc.edgeFold : tc.allDayUnfold}
          onClick={() => edges.set('allDay', !unfolded)}
        >
          {t.agenda.allDay}
        </button>
      ) : (
        <span className={s.allDayLabel}>{t.agenda.allDay}</span>
      )}
      <div className={s.allDayArea} style={{ gridTemplateColumns: columnWidths(days) }}>
        {bars.map((b) => {
          const e = b.occurrence;
          return (
            <EventPopover
              key={e.id}
              segment={{ occurrence: e }}
              className={s.allDayEvent}
              style={{
                ...cardVars(e, calendarOf(e.calendarId)),
                gridColumn: `${b.col + 1} / span ${b.span}`,
                gridRow: b.row + 1,
              }}
              dayDrag={{ weekRows: false, isLast: !b.continuesAfter }}
              onReveal={b.row >= ROWS && !unfolded ? reveal : undefined}
              flags={{
                card: true,
                bar: true,
                ...stateOf(e),
                ...(b.continuesBefore ? { 'cut-start': true as const } : {}),
                ...(b.continuesAfter ? { 'cut-end': true as const } : {}),
              }}
            >
              <BarName
                bar={b}
                days={days}
                columns={columnWidths}
                until={b.continuesAfter && untilText(allDaySpan(e).last, days[0] as Date)}
              />
            </EventPopover>
          );
        })}
        {!unfolded &&
          days.map((day, col) => {
            const rest = barsOn(bars, col).filter((b) => b.row >= ROWS);
            return rest.length > 0 ? (
              <MoreOfDay key={day.getTime()} day={day} col={col} rest={rest.map((b) => b.occurrence)} />
            ) : null;
          })}
      </div>
    </div>
  );
}

/** « + n » at the end of a day's second row: the events left out, then the details of the one picked. */
function MoreOfDay({ day, col, rest }: { day: Date; col: number; rest: Occurrence[] }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Occurrence | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useDialogFocus(open, picked);
  const change = (next: boolean) => {
    setOpen(next);
    if (next) setPicked(null);
  };
  const title = dayLong(day);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={s.allDayMore}
        style={{ gridColumn: col + 1, gridRow: ROWS }}
        aria-label={`+ ${rest.length}, ${title}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => change(true)}
      >
        + {rest.length}
      </button>
      <Popover
        triggerRef={button}
        isOpen={open}
        onOpenChange={change}
        placement="bottom end"
        offset={4}
        className={p.popover}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Dialog ref={dialog} aria-label={picked?.summary || title} className={p.dialog}>
          {picked ? (
            <EventDetails occurrence={picked} close={() => change(false)} />
          ) : (
            <>
              <Heading slot="title" className={p.title}>
                {title}
              </Heading>
              <ul className={p.rest}>
                {rest.map((o) => (
                  <li key={o.id}>
                    <button type="button" className={p.restItem} onClick={() => setPicked(o)}>
                      <Dots of={dotsOf(o, day)} />
                      <span className={p.restName}>{o.summary || t.agenda.untitled}</span>
                      <CalendarNames of={dotsOf(o, day)} />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Dialog>
      </Popover>
    </>
  );
}
