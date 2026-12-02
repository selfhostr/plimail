import type { CSSProperties, ReactNode } from 'react';
import { Button as AriaButton, Dialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import type { Calendar, Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import s from './EventPopover.module.css';
import { Pin } from './icons.tsx';
import { allDaySpan, type Segment } from './layout.ts';
import { dayLong, timeLabel, timeRange, wall } from './zone.ts';

/** "mardi 1 décembre 2026, 10:00 – 11:00", or the days an all-day event covers. */
export function whenText(o: Occurrence, zone: string): string {
  if (o.allDay) {
    const { first, last } = allDaySpan(o);
    return first.getTime() === last.getTime() ? dayLong(first) : `${dayLong(first)} – ${dayLong(last)}`;
  }
  const start = new Date(o.start);
  const end = new Date(o.end);
  const from = wall(start, zone).day;
  const to = wall(end, zone).day;
  if (from.getTime() === to.getTime()) return `${dayLong(from)}, ${timeRange(start, end, zone)}`;
  return `${dayLong(from)}, ${timeLabel(start, zone)} – ${dayLong(to)}, ${timeLabel(end, zone)}`;
}

type Props = {
  segment: Pick<Segment, 'occurrence'>;
  calendar: Calendar | undefined;
  zone: string;
  style: CSSProperties;
  className?: string;
  /** The face of the event inside the grid. */
  children: ReactNode;
};

/** An event of the grid that opens its details in a popover. */
export function EventPopover({ segment, calendar, zone, style, className, children }: Props) {
  const o = segment.occurrence;
  const title = o.summary || t.agenda.untitled;
  const people = o.attendees.map((a) => a.name ?? a.email).filter(Boolean);
  return (
    <DialogTrigger>
      <AriaButton className={className} style={style}>
        {children}
      </AriaButton>
      <Popover
        placement="right top"
        offset={8}
        className={s.popover}
        // Inside <main>, so the open dialog is still within a landmark.
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Dialog aria-label={title} className={s.dialog}>
          {({ close }) => (
            <>
              <Heading slot="title" className={s.title}>
                {title}
              </Heading>
              <p className={s.when}>{whenText(o, zone)}</p>
              {o.location && (
                <p className={s.row}>
                  <Pin />
                  <span>{o.location}</span>
                </p>
              )}
              {calendar && (
                <p className={s.row}>
                  <span aria-hidden="true" className={s.dot} style={{ background: calendar.color }} />
                  <span>{calendar.displayName ?? calendar.name}</span>
                </p>
              )}
              {o.organizer && (o.organizer.name ?? o.organizer.email) && (
                <p className={s.meta}>
                  {t.agenda.organizer} : {o.organizer.name ?? o.organizer.email}
                </p>
              )}
              {people.length > 0 && (
                <p className={s.meta}>
                  {t.agenda.attendees} : {people.join(', ')}
                </p>
              )}
              {o.description && <p className={s.description}>{o.description}</p>}
              <AriaButton className={s.close} onPress={close}>
                {t.agenda.close}
              </AriaButton>
            </>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
