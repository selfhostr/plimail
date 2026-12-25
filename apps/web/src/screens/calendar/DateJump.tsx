import { IconChevronDown } from '@plimail/ui';
import { type KeyboardEvent, useState } from 'react';
import { Button as AriaButton, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './DateJump.module.css';
import { Next, Prev } from './icons.tsx';
import { tc } from './moreStrings.ts';
import {
  addDays,
  addMonths,
  dayLong,
  dayNumber,
  isoDay,
  monthName,
  numericDay,
  parseNumericDay,
  sameDay,
  startOfMonth,
  startOfWeek,
  weekdayNarrow,
} from './zone.ts';

type Props = {
  /** The period on show, as the header writes it. */
  title: string;
  /** The day the agenda is on. */
  anchor: Date;
  today: Date;
  firstDay: number;
  onPick: (day: Date) => void;
};

/** The period's title, a button: it opens the choice of a day, typed or picked. */
export function DateJump({ title, ...props }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <AriaButton className={s.title}>
        <span className={s.titleText}>{title}</span>
        <span className={s.chevron} data-noprint>
          <IconChevronDown size="sm" />
        </span>
      </AriaButton>
      <Popover placement="bottom start" offset={6} className={s.popover}>
        <Dialog aria-label={tc.goToDate} className={s.dialog}>
          <Choice
            {...props}
            onPick={(day) => {
              setOpen(false);
              props.onPick(day);
            }}
          />
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

const YEARS = 10;

function Choice({ anchor, today, firstDay, onPick }: Omit<Props, 'title'>) {
  const [text, setText] = useState(() => numericDay(anchor));
  const [wrong, setWrong] = useState(false);
  // The day the arrows are on; the grid shows its month.
  const [cursor, setCursor] = useState(anchor);
  const month = startOfMonth(cursor);
  const first = startOfWeek(month, firstDay);
  const next = addMonths(month, 1);
  const weeks = Math.ceil((next.getTime() - first.getTime()) / (7 * 86_400_000));
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(first, i));
  const week = startOfWeek(anchor, firstDay);
  const year = month.getUTCFullYear();

  const toMonth = (target: Date) => {
    const last = addDays(addMonths(target, 1), -1).getUTCDate();
    setCursor(addDays(target, Math.min(cursor.getUTCDate(), last) - 1));
  };

  const move = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const page = { PageUp: -1, PageDown: 1 }[e.key];
    if (step === undefined && page === undefined) return;
    e.preventDefault();
    const target = step === undefined ? addMonths(month, page as number) : addDays(cursor, step);
    if (step === undefined) toMonth(target);
    else setCursor(target);
    const grid = e.currentTarget;
    requestAnimationFrame(() => grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus());
  };

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const day = parseNumericDay(text);
          if (day) onPick(day);
          else setWrong(true);
        }}
      >
        <label className={s.field}>
          {tc.goToDate}
          <input
            className={s.input}
            value={text}
            aria-invalid={wrong || undefined}
            // biome-ignore lint/a11y/noAutofocus: the dialog was opened to type or pick a date
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setText(e.currentTarget.value);
              setWrong(false);
              const day = parseNumericDay(e.currentTarget.value);
              if (day && /\d{4}/.test(e.currentTarget.value)) setCursor(day);
            }}
          />
        </label>
      </form>
      <div className={s.bar}>
        <select
          className={s.select}
          aria-label={t.agenda.month}
          value={month.getUTCMonth()}
          onChange={(e) => toMonth(new Date(Date.UTC(year, Number(e.currentTarget.value), 1)))}
        >
          {Array.from({ length: 12 }, (_, m) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the twelve months, in their order
            <option key={m} value={m}>
              {monthName(new Date(Date.UTC(2000, m, 1)))}
            </option>
          ))}
        </select>
        <select
          className={s.select}
          aria-label={tc.year}
          value={year}
          onChange={(e) => toMonth(new Date(Date.UTC(Number(e.currentTarget.value), month.getUTCMonth(), 1)))}
        >
          {Array.from({ length: 2 * YEARS + 1 }, (_, i) => year - YEARS + i).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <span className={s.grow} />
        <AriaButton
          className={s.arrow}
          aria-label={t.agenda.previousMonth}
          onPress={() => toMonth(addMonths(month, -1))}
        >
          <Prev />
        </AriaButton>
        <AriaButton className={s.arrow} aria-label={t.agenda.nextMonth} onPress={() => toMonth(next)}>
          <Next />
        </AriaButton>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrows move between the day buttons */}
      <div className={s.grid} onKeyDown={move}>
        {days.slice(0, 7).map((d) => (
          <span key={d.getTime()} aria-hidden="true" className={s.dow}>
            {weekdayNarrow(d)}
          </span>
        ))}
        {days.map((d) => (
          <button
            key={isoDay(d)}
            type="button"
            className={s.day}
            tabIndex={sameDay(d, cursor) ? 0 : -1}
            aria-label={dayLong(d)}
            aria-current={sameDay(d, today) ? 'date' : undefined}
            data-week={sameDay(startOfWeek(d, firstDay), week) || undefined}
            data-picked={sameDay(d, anchor) || undefined}
            data-outside={d.getUTCMonth() !== month.getUTCMonth() || undefined}
            onClick={() => onPick(d)}
          >
            {dayNumber(d)}
          </button>
        ))}
      </div>
    </>
  );
}
