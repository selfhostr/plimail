import type { ReactNode } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { useActions } from './actions.ts';
import { cardVars } from './color.ts';
import { EventDetails, Invitation } from './EventDetails.tsx';
import { useCalendarNames } from './EventName.tsx';
import { Clock, Notes, People, Pin, Video } from './icons.tsx';
import s from './ListView.module.css';
import { meetingLink, placeText } from './meeting.ts';
import { editableOf, isMerged, partsOf, type Shown } from './merge.ts';
import { tc } from './moreStrings.ts';
import { whenText } from './whenText.ts';
import { capitalize, sameDay, timeRange, wall, weekdayDayMonth } from './zone.ts';

/** The event picked in the list, open at its right. */
export function ListDetail({ occurrence: o, now }: { occurrence: Shown; now: Date }) {
  const { zone, edit, calendarOf } = useActions();
  const namesOf = useCalendarNames();
  const editable = editableOf(o);
  // Several events that can each be changed: each one with its own actions, as in the popover.
  if (isMerged(o) && !editable)
    return (
      <aside className={s.detail} aria-label={o.summary || t.agenda.untitled} data-noprint>
        <EventDetails occurrence={o} />
      </aside>
    );
  const link = partsOf(o).map(meetingLink).find(Boolean);
  const place = placeText(o);
  const people = partsOf(o).flatMap((part) => part.attendees);
  const names = namesOf(o);
  const event = editable ?? o;
  return (
    <aside className={s.detail} aria-label={o.summary || t.agenda.untitled} data-noprint>
      {names && (
        <p className={s.chips}>
          <span className={s.chip} style={cardVars(o, calendarOf(o.calendarId))}>
            {names}
          </span>
        </p>
      )}
      <h2 className={s.detailTitle}>{o.summary || t.agenda.untitled}</h2>
      <When occurrence={o} zone={zone} now={now} />
      {link && <Line icon={<Video />}>{tc.videoCall}</Line>}
      {place && place !== tc.videoCall && <Line icon={<Pin size={16} />}>{place}</Line>}
      {event.organizer && !event.organizerIsMe && (
        <Line icon={<People />} under={t.agenda.organizer}>
          {event.organizer.name ?? event.organizer.email}
        </Line>
      )}
      {people.map((a) => (
        <Line key={a.email ?? a.name} icon={<People />} under={tc.answerOf(a.status)}>
          {a.name ?? a.email}
        </Line>
      ))}
      {event.description && (
        <Line icon={<Notes />}>
          <span className={s.notes}>{event.description}</span>
        </Line>
      )}
      <Invitation occurrence={event} />
      {o.readOnly && !editable && <p className={s.note}>{t.agenda.readOnly}</p>}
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
    </aside>
  );
}

/** The day, then the hours and, when it is coming today, how soon. */
function When({ occurrence: o, zone, now }: { occurrence: Occurrence; zone: string; now: Date }) {
  const start = new Date(o.start);
  const day = o.allDay ? null : wall(start, zone).day;
  if (!day || !sameDay(day, wall(new Date(o.end), zone).day))
    return <Line icon={<Clock />}>{capitalize(whenText(o, zone))}</Line>;
  const minutes = Math.round((start.getTime() - now.getTime()) / 60_000);
  const ahead = minutes > 0 && sameDay(day, wall(now, zone).day) ? tc.soon(minutes) : '';
  const soon = ahead && `, ${ahead.charAt(0).toLocaleLowerCase()}${ahead.slice(1)}`;
  return (
    <Line icon={<Clock />} under={`${timeRange(start, new Date(o.end), zone)}${soon}`}>
      {capitalize(weekdayDayMonth(day))}
    </Line>
  );
}

function Line({ icon, under, children }: { icon: ReactNode; under?: string | null; children: ReactNode }) {
  return (
    <div className={s.line}>
      {icon}
      <span className={s.lineText}>
        <span>{children}</span>
        {under && <span className={s.lineUnder}>{under}</span>}
      </span>
    </div>
  );
}
