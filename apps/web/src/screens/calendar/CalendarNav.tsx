import { useNavigate } from '@tanstack/react-router';
import { useCallback, useRef, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { type Calendar, useCalendars } from '../../app/api.ts';
import { SyncButton } from '../../syncbutton/SyncButton.tsx';
import { t } from '../../strings.ts';
import { CalendarMenu, HiddenCalendars } from './CalendarManage.tsx';
import s from './CalendarNav.module.css';
import { usePointMenu } from './ContextMenu.tsx';
import { Next, Prev } from './icons.tsx';
import { useEditCalendar } from './manageQueries.ts';
import { tc } from './moreStrings.ts';
import { useNow } from './now.ts';
import { useSetCalendarVisible } from './queries.ts';
import { SharedWithMe } from './SharedWithMe.tsx';
import { anchorOf, searchFor, useAgendaSearch } from './week.ts';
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
  const params = useAgendaSearch();
  const view = params.view ?? 'week';
  const anchor = anchorOf(params.week, now, zone);
  const monday = startOfWeek(anchor, firstDay);
  const navigate = useNavigate();

  // The month of the week's Thursday (of the day or the month shown, in those views), until the user pages
  // through months; moving the agenda resets that.
  const weekKey = `${view}:${isoDay(anchor)}`;
  const [paged, setPaged] = useState<{ week: string; month: Date } | null>(null);
  const shown = view === 'week' ? startOfMonth(addDays(monday, 3)) : startOfMonth(anchor);
  const month = paged && paged.week === weekKey ? paged.month : shown;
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
            const inPeriod =
              view === 'week'
                ? sameDay(startOfWeek(d, firstDay), monday)
                : view === 'day' && sameDay(d, anchor);
            return (
              <AriaButton
                key={d.getTime()}
                className={s.day}
                aria-label={dayLong(d)}
                aria-current={isToday ? 'date' : undefined}
                data-today={isToday || undefined}
                data-week={(inMonth && inPeriod && !isToday) || undefined}
                data-outside={!inMonth || undefined}
                onPress={() => void navigate({ to: '/calendar', search: searchFor(view, d) })}
              >
                {dayNumber(d)}
              </AriaButton>
            );
          })}
        </div>
      </section>

      <div className={s.headingRow}>
        <p aria-hidden="true" className={s.heading}>
          {t.agenda.calendars}
        </p>
        <SyncButton kind="calendar" className={s.sync} />
      </div>
      {list.length > 0 && (
        <fieldset className={s.calendars}>
          <legend className="sr-only">{t.agenda.calendars}</legend>
          {list.map((c) => (
            <CalendarRow
              key={c.id}
              calendar={c}
              onVisible={(visible) => setVisible.mutate({ id: c.id, visible })}
            />
          ))}
        </fieldset>
      )}
      <HiddenCalendars />
      <SharedWithMe />
    </>
  );
}

/** One calendar of the list: its checkbox, its name (renamed in place) and its menu, which a right-click opens too. */
function CalendarRow({
  calendar: c,
  onVisible,
}: {
  calendar: Calendar;
  onVisible: (visible: boolean) => void;
}) {
  const menu = usePointMenu();
  const edit = useEditCalendar();
  const [renaming, setRenaming] = useState(false);
  const name = c.displayName ?? c.name;
  const settled = useRef(false);
  const armed = useRef(false);
  // Two frames on, once the closing menu has put the focus back where it was.
  const focusLater = useCallback((el: HTMLInputElement | null) => {
    if (el) requestAnimationFrame(() => requestAnimationFrame(() => el.focus()));
  }, []);
  const finish = (save: string | null) => {
    if (settled.current) return;
    settled.current = true;
    setRenaming(false);
    const next = save?.trim();
    // An empty name goes back to the server's.
    if (next !== undefined && next !== name)
      edit.mutate({ id: c.id, displayName: next === '' ? null : next });
  };
  return (
    <label className={s.item} onContextMenu={menu.onContextMenu}>
      <input
        type="checkbox"
        className={s.check}
        style={{ accentColor: c.color }}
        checked={c.visible}
        onChange={(e) => onVisible(e.currentTarget.checked)}
      />
      {renaming ? (
        <input
          className={s.nameEdit}
          aria-label={tc.manage.name}
          defaultValue={name}
          ref={focusLater}
          onFocus={(e) => {
            armed.current = true;
            e.currentTarget.select();
          }}
          // The menu that started the rename gives the focus back to its button as it closes: that is not a blur.
          onBlur={(e) => armed.current && finish(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              finish(e.currentTarget.value);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              finish(null);
            }
          }}
        />
      ) : (
        <span className={s.name}>{name}</span>
      )}
      <CalendarMenu
        calendar={c}
        point={menu.point}
        onPointClose={menu.close}
        onRename={() => {
          settled.current = false;
          armed.current = false;
          setRenaming(true);
        }}
      />
    </label>
  );
}

function daysIn(month: Date): number {
  return new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
}
