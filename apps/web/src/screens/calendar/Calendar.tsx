import { useNavigate } from '@tanstack/react-router';
import { Button as AriaButton } from 'react-aria-components';
import { useCalendars } from '../../app/api.ts';
import { t } from '../../strings.ts';
import s from './Calendar.module.css';
import { Next, Prev, Search } from './icons.tsx';
import { useNow } from './now.ts';
import { useWeekEvents } from './queries.ts';
import { NOW_LINE, WeekGrid } from './WeekGrid.tsx';
import { shiftWeek, useWeek } from './week.ts';
import { browserZone, isoDay, mondayOf, sameDay, wall, weekTitle } from './zone.ts';

/** The agenda, week view: `/calendar?week=YYYY-MM-DD`. */
export function CalendarScreen({ zone = browserZone(), firstDay = 1 }: { zone?: string; firstDay?: number }) {
  const now = useNow();
  const monday = useWeek(now, zone, firstDay);
  const navigate = useNavigate();
  const events = useWeekEvents(monday, zone);
  const calendars = useCalendars();

  const go = (week: Date | null) =>
    void navigate({ to: '/calendar', search: week ? { week: isoDay(week) } : {} });
  // On this week already, going to it would change nothing: the current time is brought into view instead.
  const today = () =>
    sameDay(monday, mondayOf(wall(now, zone).day))
      ? document.getElementById(NOW_LINE)?.scrollIntoView({ block: 'center' })
      : go(null);

  // A calendar the user hid shows no events; before the list loads, everything shows.
  const hidden = new Set((calendars.data ?? []).filter((c) => !c.visible || c.ignored).map((c) => c.id));
  const visible = (events.data?.events ?? []).filter((e) => !hidden.has(e.calendarId));

  return (
    <div className={s.page}>
      <header className={s.header}>
        <h1 className={s.title}>{weekTitle(monday)}</h1>
        <AriaButton
          className={s.icon}
          aria-label={t.agenda.previousWeek}
          onPress={() => go(shiftWeek(monday, -1))}
        >
          <Prev />
        </AriaButton>
        <AriaButton
          className={s.icon}
          aria-label={t.agenda.nextWeek}
          onPress={() => go(shiftWeek(monday, 1))}
        >
          <Next />
        </AriaButton>
        <AriaButton className={s.today} onPress={today}>
          {t.agenda.today}
        </AriaButton>
        <div className={s.spacer} />
        <fieldset className={s.views}>
          <legend className="sr-only">{t.agenda.view}</legend>
          <AriaButton className={s.view} isDisabled>
            {t.agenda.day}
          </AriaButton>
          <AriaButton className={s.view} data-current aria-pressed="true">
            {t.agenda.week}
          </AriaButton>
          <AriaButton className={s.view} isDisabled>
            {t.agenda.month}
          </AriaButton>
        </fieldset>
        <AriaButton className={s.icon} aria-label={t.agenda.search} isDisabled>
          <Search />
        </AriaButton>
      </header>
      {events.isError && (
        <p role="alert" className={s.error}>
          {t.agenda.unavailable}
        </p>
      )}
      <WeekGrid monday={monday} now={now} zone={zone} events={visible} calendars={calendars.data ?? []} />
    </div>
  );
}
