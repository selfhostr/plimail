import { useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { tr } from './moreStrings.ts';
import s from './ReminderEditor.module.css';
import {
  MAX_MINUTES,
  MAX_REMINDERS,
  PRESETS,
  type Reminder,
  relative,
  reminderLabel,
  UNIT_MINUTES,
  type Unit,
  unitOf,
} from './reminders.ts';
import { instantAt, isoDay, parseIsoDay, wall } from './zone.ts';

type Kind = 'none' | 'custom' | 'absolute' | `m:${number}`;

function kindOf(r: Reminder | undefined): Kind {
  if (!r) return 'none';
  if (r.kind === 'absolute') return 'absolute';
  return (PRESETS as readonly number[]).includes(r.minutes) ? `m:${r.minutes}` : 'custom';
}

/** The reminders of an event or of a calendar's default: a list of rows, each before the start or at a date. */
export function ReminderEditor({
  value,
  onChange,
  zone,
}: {
  value: Reminder[];
  onChange: (next: Reminder[]) => void;
  zone: string;
}) {
  const rows: (Reminder | undefined)[] = value.length === 0 ? [undefined] : value;
  const replace = (i: number, r: Reminder) => onChange(value.map((x, j) => (j === i ? r : x)));
  // A custom row keeps the unit the user picked, whatever the number reads best in.
  const [units, setUnits] = useState<Record<number, Unit>>({});
  // A row picked as custom stays custom while its number is typed, even when the number equals a preset.
  const [customRows, setCustomRows] = useState<ReadonlySet<number>>(new Set());

  const pick = (i: number, kind: Kind) => {
    setCustomRows((rows) => {
      const next = new Set(rows);
      if (kind === 'custom') next.add(i);
      else next.delete(i);
      return next;
    });
    if (kind === 'none') return onChange(value.filter((_, j) => j !== i));
    let next: Reminder;
    if (kind === 'absolute') {
      const at = instantAt(wall(new Date(), zone).day, 9 * 60, zone);
      next = { kind: 'absolute', at: new Date(at.getTime() + 86_400_000).toISOString() };
    } else if (kind === 'custom') {
      next = relative(value[i]?.kind === 'relative' ? value[i].minutes : 45);
    } else {
      next = relative(Number(kind.slice(2)));
    }
    if (value.length === 0) onChange([next]);
    else replace(i, next);
  };

  return (
    <div className={s.list}>
      {rows.map((r, i) => {
        const kind = customRows.has(i) && r?.kind === 'relative' ? 'custom' : kindOf(r);
        // The rows have no identity of their own: the position is the key.
        const rowKey = `row-${i}`;
        const minutes = r?.kind === 'relative' ? r.minutes : 0;
        const unit = units[i] ?? unitOf(minutes);
        return (
          <div key={rowKey} className={s.row}>
            <div className={s.line}>
              <select
                className={s.select}
                aria-label={tr.rowLabel(i)}
                value={kind}
                onChange={(e) => pick(i, e.currentTarget.value as Kind)}
              >
                {i === 0 && <option value="none">{tr.none}</option>}
                {PRESETS.map((m) => (
                  <option key={m} value={`m:${m}`}>
                    {reminderLabel(m)}
                  </option>
                ))}
                <option value="custom">{tr.custom}</option>
                <option value="absolute">{tr.absolute}</option>
              </select>
              {value.length > 0 && (
                <AriaButton
                  className={s.remove}
                  aria-label={tr.remove(i)}
                  onPress={() => {
                    setUnits({});
                    setCustomRows(new Set());
                    onChange(value.filter((_, j) => j !== i));
                  }}
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </AriaButton>
              )}
            </div>

            <div className={s.extra}>
              {kind === 'custom' && r?.kind === 'relative' && (
                <>
                  <input
                    className={s.number}
                    type="number"
                    min={0}
                    aria-label={tr.value(i)}
                    value={Math.round(minutes / UNIT_MINUTES[unit])}
                    onChange={(e) => {
                      const n = Math.max(0, Math.floor(Number(e.currentTarget.value) || 0));
                      replace(i, relative(Math.min(n * UNIT_MINUTES[unit], MAX_MINUTES)));
                    }}
                  />
                  <select
                    className={s.select}
                    aria-label={tr.unit(i)}
                    value={unit}
                    onChange={(e) => {
                      const u = e.currentTarget.value as Unit;
                      const n = Math.max(1, Math.round(minutes / UNIT_MINUTES[unit]));
                      setUnits({ ...units, [i]: u });
                      replace(i, relative(Math.min(n * UNIT_MINUTES[u], MAX_MINUTES)));
                    }}
                  >
                    {(Object.keys(UNIT_MINUTES) as Unit[]).map((u) => (
                      <option key={u} value={u}>
                        {tr.units[u]}
                      </option>
                    ))}
                  </select>
                </>
              )}

              {kind === 'absolute' && r?.kind === 'absolute' && (
                <AbsoluteFields
                  index={i}
                  at={r.at}
                  zone={zone}
                  onChange={(at) => replace(i, { kind: 'absolute', at })}
                />
              )}
            </div>
          </div>
        );
      })}
      {value.length > 0 && value.length < MAX_REMINDERS && (
        <AriaButton
          className={s.add}
          onPress={() =>
            onChange([
              ...value,
              relative(value.some((r) => r.kind === 'relative' && r.minutes === 15) ? 60 : 15),
            ])
          }
        >
          {tr.add}
        </AriaButton>
      )}
    </div>
  );
}

function AbsoluteFields({
  index,
  at,
  zone,
  onChange,
}: {
  index: number;
  at: string;
  zone: string;
  onChange: (at: string) => void;
}) {
  const w = wall(new Date(at), zone);
  const time = `${String(Math.floor(w.minutes / 60)).padStart(2, '0')}:${String(w.minutes % 60).padStart(2, '0')}`;
  const set = (day: string, hhmm: string) => {
    const d = parseIsoDay(day);
    const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
    if (!d || !m) return;
    onChange(instantAt(d, Number(m[1]) * 60 + Number(m[2]), zone).toISOString());
  };
  return (
    <>
      <input
        className={s.date}
        type="date"
        aria-label={tr.date(index)}
        value={isoDay(w.day)}
        onChange={(e) => set(e.currentTarget.value, time)}
      />
      <input
        className={s.time}
        type="time"
        aria-label={tr.time(index)}
        value={time}
        onChange={(e) => set(isoDay(w.day), e.currentTarget.value)}
      />
    </>
  );
}
