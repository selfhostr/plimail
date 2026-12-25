// A day and a time written the way the person reads them (their language, their 12 h or 24 h clock), which the
// browser's own date and time fields do not do. A day is `YYYY-MM-DD` and a time `HH:MM`, as the draft holds them.
import { cx } from '@plimail/ui';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Button as AriaButton, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { formatDate, locale, timeOptions } from '../../i18n/core.ts';
import { useCalendarView } from '../../settings/calendar/calendarPrefs.ts';
import { t } from '../../strings.ts';
import { completeClock, parseClock, stepClock } from './clock.ts';
import { parseTime } from './draft.ts';
import { Next, Prev } from './icons.tsx';
import s from './Pickers.module.css';
import {
  addDays,
  addMonths,
  clockLabel,
  isoDay,
  monthTitle,
  parseIsoDay,
  startOfMonth,
  wall,
} from './zone.ts';

/** "lun. 21 déc.", with the year when it is not this one. */
export function pickedDay(day: Date, today: Date): string {
  return formatDate(day, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(day.getUTCFullYear() === today.getUTCFullYear() ? {} : { year: 'numeric' as const }),
  });
}

/** A second day the month can be turned to pick: the last one, while the form does not write it. */
type Other = { action: string; label: string; value: string; onChange: (day: string) => void };

export function DatePick({
  label,
  value,
  onChange,
  other,
}: {
  label: string;
  value: string;
  onChange: (day: string) => void;
  other?: Other | undefined;
}) {
  const { zone, firstDay } = useCalendarView();
  const today = wall(new Date(), zone).day;
  const day = parseIsoDay(value);
  const text = day ? pickedDay(day, today) : '—';
  const [turned, setTurned] = useState(false);
  const shown = turned && other ? other : { label, value, onChange };
  return (
    <DialogTrigger onOpenChange={() => setTurned(false)}>
      <AriaButton className={s.pill} aria-label={`${label} : ${text}`} data-value={value}>
        {text}
      </AriaButton>
      <Popover
        placement="bottom start"
        offset={4}
        className={s.popover}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Dialog aria-label={shown.label} className={s.dialog}>
          {({ close }) => (
            <>
              {turned && <p className={s.turned}>{shown.label}</p>}
              <MonthPick
                key={shown.label}
                picked={parseIsoDay(shown.value)}
                today={today}
                firstDay={firstDay}
                onPick={(d) => {
                  shown.onChange(isoDay(d));
                  close();
                }}
              />
              {other && !turned && (
                <AriaButton className={s.other} onPress={() => setTurned(true)}>
                  {other.action}
                </AriaButton>
              )}
            </>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function sameMonthDay(day: Date, months: number): Date {
  const month = addMonths(startOfMonth(day), months);
  const last = addDays(addMonths(month, 1), -1).getUTCDate();
  return addDays(month, Math.min(day.getUTCDate(), last) - 1);
}

/** One month: arrows move by day and week, Page Up and Down by month (with Shift, by year). */
function MonthPick({
  picked,
  today,
  firstDay,
  onPick,
}: {
  picked: Date | null;
  today: Date;
  firstDay: number;
  onPick: (day: Date) => void;
}) {
  const [at, setAt] = useState(picked ?? today);
  const grid = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const month = startOfMonth(at);
  const start = addDays(month, -((month.getUTCDay() - firstDay + 7) % 7));
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));

  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${isoDay(at)}"]`)?.focus();
  });

  const move = (e: KeyboardEvent) => {
    const by = STEPS[e.key];
    const column = (at.getUTCDay() - firstDay + 7) % 7;
    const next =
      by !== undefined
        ? addDays(at, by)
        : e.key === 'PageUp' || e.key === 'PageDown'
          ? sameMonthDay(at, (e.key === 'PageUp' ? -1 : 1) * (e.shiftKey ? 12 : 1))
          : e.key === 'Home'
            ? addDays(at, -column)
            : e.key === 'End'
              ? addDays(at, 6 - column)
              : null;
    if (!next) return;
    e.preventDefault();
    follow.current = true;
    setAt(next);
  };

  return (
    <div className={s.month}>
      <div className={s.head}>
        <AriaButton
          className={s.step}
          aria-label={t.agenda.previousMonth}
          onPress={() => setAt(sameMonthDay(at, -1))}
        >
          <Prev />
        </AriaButton>
        <span className={s.title} aria-live="polite">
          {monthTitle(month)}
        </span>
        <AriaButton
          className={s.step}
          aria-label={t.agenda.nextMonth}
          onPress={() => setAt(sameMonthDay(at, 1))}
        >
          <Next />
        </AriaButton>
      </div>
      <div className={s.weekdays} aria-hidden="true">
        {days.slice(0, 7).map((d) => (
          <span key={d.getTime()}>
            {new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', weekday: 'narrow' })
              .format(d)
              .toUpperCase()}
          </span>
        ))}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys of the day buttons inside */}
      <div ref={grid} className={s.grid} onKeyDown={move}>
        {days.map((d) => {
          const iso = isoDay(d);
          return (
            <button
              key={iso}
              type="button"
              className={s.day}
              data-day={iso}
              data-outside={d.getUTCMonth() !== month.getUTCMonth() || undefined}
              tabIndex={iso === isoDay(at) ? 0 : -1}
              aria-label={formatDate(d, {
                timeZone: 'UTC',
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                year: 'numeric',
              })}
              aria-pressed={!!picked && iso === isoDay(picked)}
              aria-current={iso === isoDay(today) ? 'date' : undefined}
              onClick={() => onPick(d)}
            >
              {d.getUTCDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * A time, typed or stepped with the up and down arrows. What cannot be read is passed on as an empty value, so
 * that the form says it, unless `keep` asks for the last good time instead.
 */
export function TimeInput({
  label,
  value,
  onChange,
  keep = false,
}: {
  label: string;
  value: string;
  onChange: (time: string) => void;
  keep?: boolean;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const minutes = parseTime(value);
  const shown = typed ?? (minutes === null ? '' : clockLabel(minutes));
  const settle = () => {
    if (typed === null) return;
    const read = parseClock(typed);
    if (read) {
      if (read !== value) onChange(read);
      setTyped(null);
    } else if (keep) setTyped(null);
    else if (value !== '') onChange('');
  };
  return (
    <input
      type="text"
      className={cx(s.pill, s.time)}
      data-half={timeOptions().hourCycle === 'h12' || undefined}
      aria-label={label}
      autoComplete="off"
      value={shown}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const next = e.currentTarget.value;
        setTyped(next);
        const read = completeClock(next);
        if (read && read !== value) onChange(read);
      }}
      onBlur={settle}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          setTyped(null);
          onChange(stepClock(value, e.key === 'ArrowUp' ? 15 : -15));
        } else if (e.key === 'Enter' && typed !== null) {
          // The first Enter writes the time; the next one submits.
          if (parseClock(typed) !== value) e.preventDefault();
          settle();
        }
      }}
    />
  );
}
