import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useCalendars } from '../../app/api.ts';
import { t } from '../../strings.ts';
import s from './CalendarNav.module.css';
import { Next, Prev } from './icons.tsx';
import { useNow } from './now.ts';
import { useSetCalendarVisible } from './queries.ts';
import { useWeek } from './week.ts';
import {
  addDays,
  addMonths,
  browserZone,
  dayLong,
  dayNumber,
  isoDay,
  monthTitle,
  sameDay,
  startOfMonth,
  startOfWeek,
  wall,
  weekdayNarrow,
} from './zone.ts';

/** The mini month (a day opens its week) and the list of calendars, in the left column of the agenda. */
export function CalendarNav({ zone = browserZone(), firstDay = 1 }: { zone?: string; firstDay?: number }) {
  const now = useNow();
  const today = wall(now, zone).day;
  const monday = useWeek(now, zone, firstDay);
  const navigate = useNavigate();

  // The month of the week's Thursday, until the user pages through months; a new week resets that.
  const weekKey = isoDay(monday);
  const [paged, setPaged] = useState<{ week: string; month: Date } | null>(null);
  const month = paged && paged.week === weekKey ? paged.month : startOfMonth(addDays(monday, 3));
  const page = (n: number) => setPaged({ week: weekKey, month: addMonths(month, n) });

  const first = startOfWeek(month, firstDay);
  const lead = (month.getTime() - first.getTime()) / 86_400_000;
  const days = Array.from({ length: Math.ceil((lead + daysIn(month)) / 7) * 7 }, (_, i) => addDays(first, i));
  const title = monthTitle(month);

  const calendars = useCalendars();
  const setVisible = useSetCalendarVisible();
  const list = (calendars.data ?? []).filter((c) => !c.ignored);

  return (
    <>
      <section aria-label={title} className={s.month}>
        <div className={s.monthHead}>
          <span className={s.monthTitle}>{title}</span>
          <span className={s.monthNav}>
            <AriaButton className={s.small} aria-label={t.agenda.previousMonth} onPress={() => page(-1)}>
              <Prev size={14} />
            </AriaButton>
            <AriaButton className={s.small} aria-label={t.agenda.nextMonth} onPress={() => page(1)}>
              <Next size={14} />
            </AriaButton>
          </span>
        </div>
        <div className={s.grid}>
          {days.slice(0, 7).map((d) => (
            <span key={d.getTime()} aria-hidden="true" className={s.dow}>
              {weekdayNarrow(d)}
            </span>
          ))}
          {days.map((d) => {
            const inMonth = d.getUTCMonth() === month.getUTCMonth();
            const isToday = sameDay(d, today);
            const inWeek = sameDay(startOfWeek(d, firstDay), monday);
            return (
              <AriaButton
                key={d.getTime()}
                className={s.day}
                aria-label={dayLong(d)}
                aria-current={isToday ? 'date' : undefined}
                data-today={isToday || undefined}
                data-week={(inMonth && inWeek && !isToday) || undefined}
                data-outside={!inMonth || undefined}
                onPress={() => void navigate({ to: '/calendar', search: { week: isoDay(d) } })}
              >
                {dayNumber(d)}
              </AriaButton>
            );
          })}
        </div>
      </section>

      {list.length > 0 && (
        <>
          <p aria-hidden="true" className={s.heading}>
            {t.agenda.calendars}
          </p>
          <fieldset className={s.calendars}>
            <legend className="sr-only">{t.agenda.calendars}</legend>
            {list.map((c) => (
              <label key={c.id} className={s.item}>
                <input
                  type="checkbox"
                  className={s.check}
                  checked={c.visible}
                  onChange={(e) => setVisible.mutate({ id: c.id, visible: e.currentTarget.checked })}
                />
                <span className={s.name}>{c.displayName ?? c.name}</span>
              </label>
            ))}
          </fieldset>
        </>
      )}
    </>
  );
}

function daysIn(month: Date): number {
  return new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
}
