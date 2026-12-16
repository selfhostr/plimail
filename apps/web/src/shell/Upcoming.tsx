import { IconCalendar, IconChevronDown, IconChevronUp, Panel } from '@plimail/ui';
import { type CSSProperties, useId, useState } from 'react';
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { useCalendars, useUpcomingEvents } from '../app/api.ts';
import { eventColor } from '../screens/calendar/color.ts';
import { usePatchPreferences, usePreferencesQuery } from '../settings/prefs.ts';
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
  const prefs = usePreferencesQuery();
  const patch = usePatchPreferences();

  const colors = new Map((calendars.data ?? []).map((c) => [c.id, c]));
  // A calendar that is gone (removed, ignored) reads as « all », and the menu shows it.
  const chosen = colors.has(prefs.data?.upcomingCalendarId ?? '')
    ? (prefs.data?.upcomingCalendarId ?? '')
    : '';
  const next = (events.data?.events ?? [])
    .filter((e) => (chosen ? e.calendarId === chosen : colors.get(e.calendarId)?.visible !== false))
    .filter((e) => parseStart(e.end, e.allDay).getTime() > now.getTime())
    .sort((a, b) => parseStart(a.start, a.allDay).getTime() - parseStart(b.start, b.allDay).getTime())
    .slice(0, MAX);

  return (
    <Panel aria-label={t.upcoming} className={s.upcoming}>
      <div className={s.header}>
        <AriaButton
          className={s.toggle}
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
        {calendars.data ? (
          <MenuTrigger>
            <AriaButton
              className={s.filter}
              data-active={chosen ? '' : undefined}
              aria-label={t.upcomingFilter.label}
            >
              <IconCalendar size="sm" />
            </AriaButton>
            <Popover placement="bottom end" offset={4} className={s.popover}>
              <Menu
                className={s.menu}
                aria-label={t.upcomingFilter.label}
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={[chosen || 'all']}
                onAction={(key) =>
                  patch.mutate(
                    key === 'hide'
                      ? { upcomingEnabled: false }
                      : { upcomingCalendarId: key === 'all' ? '' : String(key) },
                  )
                }
              >
                <MenuItem id="all" className={s.menuItem} textValue={t.upcomingFilter.all}>
                  {t.upcomingFilter.all}
                </MenuItem>
                {calendars.data.map((c) => (
                  <MenuItem key={c.id} id={c.id} className={s.menuItem} textValue={c.name}>
                    <span
                      aria-hidden="true"
                      className={s.swatch}
                      style={{ '--event-color': c.color } as CSSProperties}
                    />
                    {c.name}
                  </MenuItem>
                ))}
                <MenuItem id="hide" className={s.menuItem} textValue={t.upcomingFilter.hide}>
                  {t.upcomingFilter.hide}
                </MenuItem>
              </Menu>
            </Popover>
          </MenuTrigger>
        ) : null}
      </div>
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
                style={{ '--event-color': eventColor(e, colors.get(e.calendarId)) } as CSSProperties}
              >
                <span aria-hidden="true" className={s.dot} />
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
