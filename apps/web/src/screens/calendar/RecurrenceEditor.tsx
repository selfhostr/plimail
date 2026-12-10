import { useId, useState } from 'react';
import { tx } from './extra.ts';
import { trc } from './moreStrings.ts';
import s from './RecurrenceEditor.module.css';
import {
  dayName,
  effectiveDays,
  type Freq,
  isLastOf,
  MAX_COUNT,
  MAX_INTERVAL,
  type Monthly,
  monthlyModes,
  newRule,
  nthOf,
  ordinal,
  type Rule,
  describe as sayRule,
  WEEKDAYS,
  type Weekday,
  weekdayOf,
} from './recurrence.ts';
import { addDays, isoDay } from './zone.ts';

type Preset = 'NONE' | Freq | 'custom';
const FREQS: Freq[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
const LETTER: Record<Weekday, string> = { MO: 'L', TU: 'M', WE: 'M', TH: 'J', FR: 'V', SA: 'S', SU: 'D' };

/** The ways a monthly rule may follow `start`: a lenient editor also offers the 29th to the 31st. */
function modesOf(start: Date, lenient: boolean): Monthly[] {
  const modes = monthlyModes(start);
  return lenient && !modes.includes('day') ? ['day', ...modes] : modes;
}

/** A new rule of `freq`; a lenient editor starts a monthly rule on the start's day of the month. */
function freshRule(freq: Freq, start: Date, lenient: boolean): Rule {
  const rule = newRule(freq, start);
  return lenient && freq === 'MONTHLY' ? { ...rule, monthly: 'day' } : rule;
}

function presetOf(rule: Rule | null, start: Date, lenient: boolean): Preset {
  if (!rule) return 'NONE';
  const plain =
    rule.interval === 1 &&
    (rule.freq !== 'WEEKLY' || effectiveDays(rule, start).length === 1) &&
    (rule.freq !== 'MONTHLY' || rule.monthly === (modesOf(start, lenient)[0] ?? 'last'));
  return plain ? rule.freq : 'custom';
}

/** The recurrence of an event: a few presets, a custom rule, an end, and the rule in words. */
export function RecurrenceEditor({
  value,
  onChange,
  start,
  rulesSupported,
  lenient = false,
  disabled,
  describedBy,
}: {
  value: Rule | null;
  onChange: (next: Rule | null) => void;
  /** The day the rule counts from. */
  start: Date;
  /** The server can hold several weekdays and "the Nth weekday". */
  rulesSupported: boolean;
  /** The server takes a monthly rule on the 29th to the 31st and a yearly one on 29 February (tasks). */
  lenient?: boolean;
  disabled: boolean;
  describedBy?: string | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const preset = presetOf(value, start, lenient);
  const showDetails = !!value && (preset === 'custom' || open);

  const patch = (p: Partial<Rule>) => value && onChange({ ...value, ...p });
  const pick = (next: Preset) => {
    if (next === 'NONE') {
      setOpen(false);
      return onChange(null);
    }
    const end = value?.end ?? { kind: 'never' as const };
    if (next === 'custom') {
      setOpen(true);
      return onChange(value ?? { ...freshRule('WEEKLY', start, lenient), end });
    }
    setOpen(false);
    onChange({ ...freshRule(next, start, lenient), end });
  };

  const modes = modesOf(start, lenient).filter((m) => m === 'day' || rulesSupported);
  const nth = ordinal(nthOf(start));
  const monthlyLabel = (m: Monthly): string =>
    m === 'day'
      ? trc.monthly.day(start.getUTCDate())
      : m === 'nth'
        ? trc.monthly.nth(nth, dayName(weekdayOf(start)))
        : trc.monthly.last(dayName(weekdayOf(start)));
  // A month that lacks the day, on a rule kept as it was found.
  const lacksDays = value?.freq === 'MONTHLY' && value.monthly === 'day' && start.getUTCDate() > 28;
  const monthlyValue = value?.freq === 'MONTHLY' && modes.includes(value.monthly) ? value.monthly : '';

  return (
    <div className={s.editor}>
      <select
        id={`${id}-rep`}
        className={s.select}
        aria-label={tx.repeat}
        value={preset}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(e) => pick(e.currentTarget.value as Preset)}
      >
        <option value="NONE">{trc.never}</option>
        {FREQS.map((f) => (
          <option key={f} value={f}>
            {trc.presets[f]}
          </option>
        ))}
        <option value="custom">{trc.custom}</option>
      </select>

      {showDetails && value && (
        <div className={s.details}>
          <div className={s.line}>
            <label htmlFor={`${id}-n`} className={s.text}>
              {trc.every}
            </label>
            <input
              id={`${id}-n`}
              className={s.number}
              type="number"
              min={1}
              max={MAX_INTERVAL}
              aria-label={trc.everyLabel}
              value={Number.isNaN(value.interval) ? '' : value.interval}
              onChange={(e) =>
                patch({ interval: e.currentTarget.value === '' ? Number.NaN : Number(e.currentTarget.value) })
              }
            />
            <select
              className={s.select}
              aria-label={trc.unitLabel}
              value={value.freq}
              onChange={(e) => {
                const freq = e.currentTarget.value as Freq;
                onChange({ ...freshRule(freq, start, lenient), interval: value.interval, end: value.end });
              }}
            >
              {FREQS.map((f) => (
                <option key={f} value={f}>
                  {trc.units[f]}
                </option>
              ))}
            </select>
          </div>

          {value.freq === 'WEEKLY' &&
            (rulesSupported ? (
              <fieldset className={s.days}>
                <legend className="sr-only">{trc.daysLabel}</legend>
                {WEEKDAYS.map((d) => {
                  const on = effectiveDays(value, start).includes(d);
                  const locked = d === weekdayOf(start);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={s.day}
                      aria-pressed={on}
                      aria-label={dayName(d)}
                      title={locked ? trc.startDayLocked : dayName(d)}
                      disabled={locked}
                      onClick={() =>
                        patch({
                          byDay: WEEKDAYS.filter((x) =>
                            x === d ? !on : effectiveDays(value, start).includes(x),
                          ),
                        })
                      }
                    >
                      {LETTER[d]}
                    </button>
                  );
                })}
              </fieldset>
            ) : (
              <p className={s.hint}>{trc.noMoreDays}</p>
            ))}

          {value.freq === 'MONTHLY' && (
            <div className={s.line}>
              <select
                className={s.select}
                aria-label={trc.monthlyLabel}
                value={monthlyValue}
                onChange={(e) => patch({ monthly: e.currentTarget.value as Monthly })}
              >
                {monthlyValue === '' && <option value="">{trc.monthsMissing}</option>}
                {modes.map((m) => (
                  <option key={m} value={m}>
                    {monthlyLabel(m)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {value && (
        <div className={s.line}>
          <select
            className={s.select}
            aria-label={trc.endLabel}
            value={value.end.kind}
            onChange={(e) => {
              const kind = e.currentTarget.value;
              if (kind === 'never') patch({ end: { kind: 'never' } });
              else if (kind === 'count') patch({ end: { kind: 'count', count: 10 } });
              else patch({ end: { kind: 'until', until: isoDay(addDays(start, 30)) } });
            }}
          >
            <option value="never">{trc.end.never}</option>
            <option value="count">{trc.end.count}</option>
            <option value="until">{trc.end.until}</option>
          </select>
          {value.end.kind === 'count' && (
            <>
              <input
                className={s.number}
                type="number"
                min={1}
                max={MAX_COUNT}
                aria-label={trc.countLabel}
                value={Number.isNaN(value.end.count) ? '' : value.end.count}
                onChange={(e) =>
                  patch({
                    end: {
                      kind: 'count',
                      count: e.currentTarget.value === '' ? Number.NaN : Number(e.currentTarget.value),
                    },
                  })
                }
              />
              <span className={s.text}>{trc.occurrences}</span>
            </>
          )}
          {value.end.kind === 'until' && (
            <input
              className={s.date}
              type="date"
              aria-label={trc.untilLabel}
              value={value.end.until}
              onChange={(e) => patch({ end: { kind: 'until', until: e.currentTarget.value } })}
            />
          )}
        </div>
      )}

      {value && (
        <output className={s.summary} aria-label={trc.summary}>
          {sayRule(value, start)}
          {lacksDays || (value.freq === 'MONTHLY' && value.monthly === 'last' && !isLastOf(start))
            ? ` ${trc.monthsMissing}`
            : ''}
        </output>
      )}
    </div>
  );
}
