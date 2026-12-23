import s from './DayStrip.module.css';
import { tc } from './moreStrings.ts';
import { dayLong, dayNumber, sameDay, weekdayShort } from './zone.ts';

type Props = {
  days: Date[];
  /** How many occurrences each day holds, in the order of `days`. */
  counts: number[];
  today: Date;
  /** The day on show. */
  current: Date;
  onPick: (day: Date) => void;
};

/** The dots under a day stop there: past it, the day is simply busy. */
const DOTS = 3;

/** The week above the day view: a button a day, with a dot for each event. */
export function DayStrip({ days, counts, today, current, onPick }: Props) {
  return (
    <div className={s.strip} data-noprint>
      {days.map((day, i) => {
        const n = counts[i] ?? 0;
        return (
          <button
            key={day.getTime()}
            type="button"
            className={s.day}
            data-today={sameDay(day, today) || undefined}
            aria-current={sameDay(day, current) ? 'date' : undefined}
            onClick={() => onPick(day)}
          >
            <span className="sr-only">{tc.dayLoad(dayLong(day), n)}</span>
            <span aria-hidden="true" className={s.number}>
              {dayNumber(day)}
            </span>
            <span aria-hidden="true" className={s.name}>
              {weekdayShort(day)}
            </span>
            {n > 0 && (
              <span aria-hidden="true" className={s.dots}>
                {Array.from({ length: Math.min(n, DOTS) }, (_, dot) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: identical dots, they have nothing else
                  <span key={dot} className={s.dot} />
                ))}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
