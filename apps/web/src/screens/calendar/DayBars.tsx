import { loadHeight } from './agendaViews.ts';
import s from './DayBars.module.css';
import { tc } from './moreStrings.ts';
import { dayLong, sameDay, weekdayDay } from './zone.ts';

type Props = {
  days: Date[];
  /** How many occurrences each day holds, in the order of `days`. */
  counts: number[];
  today: Date;
  /** The day the agenda is on (the day view), drawn in the strongest ink. */
  current?: Date;
  onPick: (day: Date) => void;
  /** `strip`: the week above the day view; `band`: the week of the list. */
  variant: 'strip' | 'band';
};

/** The days of a week as bars as high as they are loaded; a free day is a dashed stub. Each one is a button. */
export function DayBars({ days, counts, today, current, onPick, variant }: Props) {
  return (
    <div className={s.bars} data-variant={variant}>
      {days.map((day, i) => {
        const n = counts[i] ?? 0;
        const isCurrent = current ? sameDay(day, current) : sameDay(day, today);
        const past = day.getTime() < today.getTime();
        return (
          <button
            key={day.getTime()}
            type="button"
            className={s.day}
            data-current={isCurrent || undefined}
            aria-current={current && isCurrent ? 'date' : undefined}
            onClick={() => onPick(day)}
          >
            <span className="sr-only">{tc.dayLoad(dayLong(day), n)}</span>
            <span
              aria-hidden="true"
              className={s.bar}
              data-free={n === 0 || undefined}
              data-past={past || undefined}
              style={{ height: loadHeight(n) }}
            />
            <span aria-hidden="true" className={s.label}>
              {weekdayDay(day)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
