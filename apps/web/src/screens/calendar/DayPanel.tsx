import type { ReactNode } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { listDays, nextUp, underWay } from './agendaViews.ts';
import s from './DayPanel.module.css';
import { CalendarNames, Dots } from './EventName.tsx';
import { EventPopover } from './EventPopover.tsx';
import { Clock, People, Pin } from './icons.tsx';
import { daySegments } from './layout.ts';
import { meetingLink, placeText } from './meeting.ts';
import { dotsOf, editableOf, isMerged, partsOf, peopleOf, type Shown } from './merge.ts';
import { tc } from './moreStrings.ts';
import { addDays, dayMonth, dayTitle, sameDay, timeLabel, timeRange, wall, weekdayLong } from './zone.ts';

/** The days that hold something the panel lists, and the events it shows of each. */
const DAYS = 3;
const EVENTS = 4;

type Props = {
  day: Date;
  /** The days after it that were read. */
  after: Date[];
  now: Date;
  zone: string;
  events: Occurrence[];
  onOpenDay: (day: Date) => void;
};

const capital = (text: string) => text.replace(/^./, (c) => c.toLocaleUpperCase());

/** Beside the hours of a day: the event to come, ready to join or edit, and what begins on the days after. */
export function DayPanel({ day, after, now, zone, events, onOpenDay }: Props) {
  const today = wall(now, zone).day;
  const isToday = sameDay(day, today);
  const next = isToday ? nextUp(events, now, zone) : null;
  const going = isToday && !next ? underWay(events, now) : null;
  const shown = next?.occurrence ?? going ?? (isToday ? null : daySegments(events, day, zone)[0]?.occurrence);
  // From the day itself, so that what lasts from the day after is on that day, not already running.
  const { byDay } = listDays(events, [day, ...after], zone);
  const coming = after
    .map((d) => ({ day: d, items: byDay.get(d.getTime()) ?? [] }))
    .filter((d) => d.items.length > 0)
    .slice(0, DAYS);

  const heading = (d: Date) => {
    // "lundi 28", and the month when it is not the day's own.
    const name = d.getUTCMonth() === day.getUTCMonth() ? dayTitle(d) : `${weekdayLong(d)} ${dayMonth(d)}`;
    return capital(sameDay(d, addDays(today, 1)) ? `${tc.tomorrow}, ${name}` : name);
  };

  return (
    <aside className={s.panel} aria-label={tc.dayPanel}>
      {shown ? (
        <NextEvent
          key={shown.id}
          occurrence={shown}
          label={next ? tc.soon(next.minutes) : going ? tc.underWay : tc.firstOf}
        />
      ) : (
        isToday && <p className={s.nothing}>{tc.nothingAhead}</p>
      )}
      {coming.map(({ day: d, items }) => (
        <section key={d.getTime()} className={s.day}>
          <h2 className={s.heading}>{heading(d)}</h2>
          <ul className={s.items}>
            {items.slice(0, EVENTS).map((e) => (
              <li key={e.id}>
                <EventPopover segment={{ occurrence: e }} className={s.item} style={{}}>
                  <span className={s.time}>
                    {e.allDay ? tc.wholeDay : timeLabel(new Date(e.start), zone)}
                  </span>
                  <Dots of={dotsOf(e)} />
                  <span className={s.name}>{e.summary || t.agenda.untitled}</span>
                  <CalendarNames of={dotsOf(e)} />
                </EventPopover>
              </li>
            ))}
          </ul>
          {items.length > EVENTS && (
            <AriaButton className={s.more} onPress={() => onOpenDay(d)}>
              {t.agenda.more(items.length - EVENTS)}
            </AriaButton>
          )}
        </section>
      ))}
    </aside>
  );
}

function NextEvent({ occurrence: o, label }: { occurrence: Shown; label: string }) {
  const { zone, edit } = useActions();
  const link = partsOf(o).map(meetingLink).find(Boolean);
  const editable = editableOf(o);
  const place = placeText(o);
  const people = peopleOf(o);
  return (
    <section className={s.next}>
      <p className={s.label}>{label}</p>
      <h2 className={s.nextTitle}>
        <EventPopover segment={{ occurrence: o }} className={s.open} style={{}}>
          {isMerged(o) && <Dots of={dotsOf(o)} />}
          {o.summary || t.agenda.untitled}
          <CalendarNames of={dotsOf(o)} />
        </EventPopover>
      </h2>
      <Line icon={<Clock />}>{timeRange(new Date(o.start), new Date(o.end), zone)}</Line>
      {place && <Line icon={<Pin size={16} />}>{place}</Line>}
      {people && <Line icon={<People />}>{people}</Line>}
      {(link || editable) && (
        <div className={s.actions}>
          {link && (
            <a className={s.join} href={link} target="_blank" rel="noopener noreferrer">
              {tc.join}
            </a>
          )}
          {editable && (
            <AriaButton className={s.edit} onPress={() => edit(editable)}>
              {t.agenda.edit}
            </AriaButton>
          )}
        </div>
      )}
    </section>
  );
}

function Line({ icon, children }: { icon: ReactNode; children: string }) {
  return (
    <p className={s.line}>
      {icon}
      <span>{children}</span>
    </p>
  );
}
