import { IconChevronDown, IconChevronUp, Panel } from '@plimail/ui';
import { type CSSProperties, useId, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useCalendars, useUpcomingEvents } from '../app/api.ts';
import { LoadError, SkeletonRows } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import s from './Upcoming.module.css';
import { parseStart, whenLabel } from './when.ts';

const DAYS = 7;
const MAX = 3;

/** The next events of the week, from the visible calendars. */
export function Upcoming({ now = new Date() }: { now?: Date }) {
  const [open, setOpen] = useState(true);
  const listId = useId();
  const events = useUpcomingEvents(now, DAYS);
  const calendars = useCalendars();

  const colors = new Map((calendars.data ?? []).map((c) => [c.id, c]));
  const next = (events.data?.events ?? [])
    .filter((e) => colors.get(e.calendarId)?.visible !== false)
    .filter((e) => parseStart(e.end, e.allDay).getTime() > now.getTime())
    .sort((a, b) => parseStart(a.start, a.allDay).getTime() - parseStart(b.start, b.allDay).getTime())
    .slice(0, MAX);

  return (
    <Panel aria-label={t.upcoming} className={s.upcoming}>
      <AriaButton
        className={s.header}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onPress={() => setOpen(!open)}
      >
        <span className={s.title}>{t.upcoming}</span>
        {open ? (
          <IconChevronUp size="sm" className={s.chevron} />
        ) : (
          <IconChevronDown size="sm" className={s.chevron} />
        )}
      </AriaButton>
      {open &&
        (events.isError ? (
          <div id={listId} className={s.note}>
            <LoadError message={t.upcomingUnavailable} onRetry={() => void events.refetch()} />
          </div>
        ) : events.isPending ? (
          <div id={listId} className={s.note}>
            <SkeletonRows count={2} />
          </div>
        ) : next.length === 0 ? (
          <p id={listId} className={s.note}>
            {t.upcomingEmpty}
          </p>
        ) : (
          <ul id={listId} className={s.list}>
            {next.map((e) => (
              <li
                key={e.id}
                className={s.event}
                style={{ '--event-color': colors.get(e.calendarId)?.color } as CSSProperties}
              >
                <span aria-hidden="true" className={s.bar} />
                <span className={s.text}>
                  <span className={s.summary}>{e.summary}</span>
                  <span className={s.when}>{whenLabel(e.start, e.allDay, now)}</span>
                </span>
              </li>
            ))}
          </ul>
        ))}
    </Panel>
  );
}
