// A task's repeat rule (the RRULE string of the contract) as the calendar's recurrence editor holds it, and
// back. A rule the editor cannot show without changing it (BYSETPOS, the last day of the month, several
// months...) is `unsupported`: the panel says so and leaves it alone, so a task made elsewhere keeps its rule.
//
// What the server (#269, #282) does with the days that are not in every month: a monthly rule on the 29th,
// 30th or 31st has no instance in a month without that day, and a yearly rule on 29 February comes round in
// leap years only. The adapter writes them as asked (an explicit BYMONTHDAY) and the panel says so, instead of
// refusing them as the agenda does.
import {
  fromWire,
  type Problem,
  problemOf,
  type Rule,
  toWire,
  WEEKDAYS,
  type Weekday,
  type WireRule,
  weekdayOf,
} from '../calendar/recurrence.ts';
import { parseIsoDay } from '../calendar/zone.ts';
import type { Task } from './contract.ts';

export type TaskRule = { state: 'none' } | { state: 'ok'; rule: Rule } | { state: 'unsupported' };

type Due = NonNullable<Task['due']>;

/** The day a repeating task counts from: its due date, else its start date. */
export function anchorOf(task: Pick<Task, 'due' | 'start'>): Date | null {
  const value = (task.due ?? task.start)?.value;
  return parseIsoDay(value?.slice(0, 10));
}

const KEYS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'COUNT', 'UNTIL']);

/** The editor's rule for `rrule`, or why there is none. */
export function ruleOfTask(rrule: string | null, start: Date): TaskRule {
  if (!rrule?.trim()) return { state: 'none' };
  const parts = new Map<string, string>();
  for (const part of rrule.replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = part.split('=');
    if (!k || v === undefined || v === '') return { state: 'unsupported' };
    const key = k.toUpperCase();
    if (!KEYS.has(key) || parts.has(key)) return { state: 'unsupported' };
    parts.set(key, v.toUpperCase());
  }
  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') {
    return { state: 'unsupported' };
  }
  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
  if (!Number.isInteger(interval) || interval < 1) return { state: 'unsupported' };
  if (parts.has('COUNT') && parts.has('UNTIL')) return { state: 'unsupported' };

  const byDay: { n: number | null; day: Weekday }[] = [];
  for (const item of parts.get('BYDAY')?.split(',') ?? []) {
    const m = /^(-?\d)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(item);
    if (!m) return { state: 'unsupported' };
    byDay.push({ n: m[1] === undefined ? null : Number(m[1]), day: m[2] as Weekday });
  }
  const monthDays = (parts.get('BYMONTHDAY')?.split(',') ?? []).map(Number);
  if (monthDays.some((n) => !Number.isInteger(n))) return { state: 'unsupported' };

  // A yearly rule on its own month and day is the plain yearly rule; any other BYMONTH is not the editor's.
  if (parts.has('BYMONTH')) {
    if (freq !== 'YEARLY' || parts.get('BYMONTH') !== String(start.getUTCMonth() + 1)) {
      return { state: 'unsupported' };
    }
    if (monthDays.length > 0 && !(monthDays.length === 1 && monthDays[0] === start.getUTCDate())) {
      return { state: 'unsupported' };
    }
    monthDays.length = 0;
  }
  // What a rule leaves out comes from the start, as RFC 5545 says.
  if (freq === 'WEEKLY' && byDay.length === 0) byDay.push({ n: null, day: weekdayOf(start) });
  if (freq === 'MONTHLY' && byDay.length === 0 && monthDays.length === 0) monthDays.push(start.getUTCDate());

  const wire: WireRule = { freq, interval };
  if (byDay.length > 0) wire.byDay = byDay;
  if (monthDays.length > 0) wire.byMonthDay = monthDays;
  if (parts.has('COUNT')) wire.count = Number(parts.get('COUNT'));
  if (parts.has('UNTIL')) {
    const u = /^(\d{4})(\d{2})(\d{2})/.exec(parts.get('UNTIL') ?? '');
    if (!u) return { state: 'unsupported' };
    wire.until = `${u[1]}-${u[2]}-${u[3]}`;
  }
  if (wire.count !== undefined && !Number.isInteger(wire.count)) return { state: 'unsupported' };
  const rule = fromWire(wire, start);
  return rule ? { state: 'ok', rule } : { state: 'unsupported' };
}

/** `YYYYMMDDTHHMMSS`, in UTC or floating, of the wall time `time` on `day` in `tzid`. */
function untilDateTime(day: string, time: string, tzid: string | null, utc: boolean): string {
  const compact = day.replaceAll('-', '');
  const hms = time.replaceAll(':', '').padEnd(6, '0').slice(0, 6);
  if (!tzid && !utc) return `${compact}T${hms}`;
  if (!tzid) return `${compact}T${hms}Z`;
  const wall = Date.UTC(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
    Number(hms.slice(0, 2)),
    Number(hms.slice(2, 4)),
    Number(hms.slice(4, 6)),
  );
  const offsetAt = (at: number): number => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tzid,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
        .formatToParts(new Date(at))
        .map((x) => [x.type, Number(x.value)]),
    ) as Record<string, number>;
    return (
      Date.UTC(p.year as number, (p.month as number) - 1, p.day as number, p.hour, p.minute, p.second) - at
    );
  };
  let at = wall - offsetAt(wall);
  at = wall - offsetAt(at);
  return `${new Date(at).toISOString().slice(0, 19).replaceAll(/[-:]/g, '')}Z`;
}

/** The value of UNTIL that the server wants for this task's date: a date, or a date-time of the date's kind. */
export function untilValue(day: string, date: Due): string {
  if (date.dateOnly) return day.replaceAll('-', '');
  const time = date.value.slice(11, 19) || '000000';
  return untilDateTime(day, time, date.tzid ?? null, date.value.endsWith('Z'));
}

/** The RRULE string for the editor's rule, as written for the task's date (`date`). */
export function rruleOfRule(rule: Rule, start: Date, date: Due): string {
  const w = toWire(rule, start);
  const out = [`FREQ=${w.freq}`];
  if (w.interval > 1) out.push(`INTERVAL=${w.interval}`);
  if (w.byDay?.length) {
    const days =
      w.freq === 'WEEKLY'
        ? WEEKDAYS.filter((d) => w.byDay?.some((x) => x.day === d)).join(',')
        : w.byDay.map((x) => `${x.n ?? ''}${x.day}`).join(',');
    out.push(`BYDAY=${days}`);
  }
  if (w.byMonthDay?.length) out.push(`BYMONTHDAY=${w.byMonthDay.join(',')}`);
  if (w.count != null) out.push(`COUNT=${w.count}`);
  if (w.until) out.push(`UNTIL=${untilValue(w.until, date)}`);
  return out.join(';');
}

/** What stops a rule from being sent. The 29th to the 31st and 29 February are not problems here: the server takes them. */
export function repeatProblem(rule: Rule, start: Date): Problem | null {
  const problem = problemOf(rule, start, true);
  return problem === 'leapDay' || problem === 'monthlyDay' ? null : problem;
}

/** What the panel says under the editor about days that are not in every month or year; null when none. */
export function dayNote(rule: Rule, start: Date): 'shortMonth' | 'leapDay' | null {
  if (rule.freq === 'MONTHLY' && rule.monthly === 'day' && start.getUTCDate() > 28) return 'shortMonth';
  if (rule.freq === 'YEARLY' && start.getUTCMonth() === 1 && start.getUTCDate() === 29) return 'leapDay';
  return null;
}
