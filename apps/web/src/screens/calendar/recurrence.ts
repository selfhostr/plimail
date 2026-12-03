// The recurrence of an event, as the editor holds it, and what it may say. A rule is only accepted when its dates
// are known to come out right: the editor offers no "the 31st" (a month without one has no occurrence, and
// servers differ on what they do then), no 29 February, and always a day of the rule that is the start's own day.
import { addDays, isoDay, parseIsoDay } from './zone.ts';

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export type End = { kind: 'never' } | { kind: 'count'; count: number } | { kind: 'until'; until: string };
/** How a monthly rule picks its day: the same number each month, the same Nth weekday, or the last such weekday. */
export type Monthly = 'day' | 'nth' | 'last';

export type Rule = {
  freq: Freq;
  interval: number;
  /** The weekdays of a weekly rule; the start's own weekday is always one of them. */
  byDay: Weekday[];
  monthly: Monthly;
  end: End;
};

export const MAX_INTERVAL = 1000;
export const MAX_COUNT = 10000;
/** The weekdays in the order of a French week. */
export const WEEKDAYS: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const OF_UTC_DAY: Weekday[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export function weekdayOf(day: Date): Weekday {
  return OF_UTC_DAY[day.getUTCDay()] as Weekday;
}

function monthLength(day: Date): number {
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
}

/** Which of its weekday this day is in its month: 1 to 5. */
export function nthOf(day: Date): number {
  return Math.ceil(day.getUTCDate() / 7);
}

/** True when no later day of the month has the same weekday. */
export function isLastOf(day: Date): boolean {
  return day.getUTCDate() + 7 > monthLength(day);
}

/** The ways a monthly rule can follow this start, which are always the start's own date. */
export function monthlyModes(start: Date): Monthly[] {
  const modes: Monthly[] = [];
  if (start.getUTCDate() <= 28) modes.push('day');
  if (nthOf(start) <= 4) modes.push('nth');
  if (isLastOf(start)) modes.push('last');
  return modes;
}

export function newRule(freq: Freq, start: Date): Rule {
  return {
    freq,
    interval: 1,
    byDay: [weekdayOf(start)],
    monthly: monthlyModes(start)[0] ?? 'last',
    end: { kind: 'never' },
  };
}

/** The weekdays a weekly rule really uses: its own, plus the start's, in week order. */
export function effectiveDays(rule: Rule, start: Date): Weekday[] {
  const set = new Set<Weekday>([...rule.byDay, weekdayOf(start)]);
  return WEEKDAYS.filter((d) => set.has(d));
}

export type Problem =
  | 'interval'
  | 'count'
  | 'until'
  | 'untilBeforeStart'
  | 'leapDay'
  | 'monthlyDay'
  | 'unsupported';

/**
 * What stops a rule from being saved. 29 February has no occurrence three years out of four, and a monthly
 * rule on the 29th, 30th or 31st skips months: neither is offered. Several weekdays and "the Nth weekday" need a
 * server that holds them (`rules`): on one that does not, the contract's rule would say something else.
 */
export function problemOf(rule: Rule, start: Date, rules = false): Problem | null {
  if (!Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > MAX_INTERVAL)
    return 'interval';
  if (rule.end.kind === 'count') {
    if (!Number.isInteger(rule.end.count) || rule.end.count < 1 || rule.end.count > MAX_COUNT) return 'count';
  }
  if (rule.end.kind === 'until') {
    const until = parseIsoDay(rule.end.until);
    if (!until) return 'until';
    if (until.getTime() < start.getTime()) return 'untilBeforeStart';
  }
  if (rule.freq === 'YEARLY' && start.getUTCMonth() === 1 && start.getUTCDate() === 29) return 'leapDay';
  if (rule.freq === 'MONTHLY') {
    if (!monthlyModes(start).includes(rule.monthly)) return 'monthlyDay';
  }
  if (!rules && !expressible(rule, start)) return 'unsupported';
  return null;
}

export function sameRule(a: Rule | null, b: Rule | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.freq === b.freq &&
    a.interval === b.interval &&
    a.monthly === b.monthly &&
    a.byDay.join() === b.byDay.join() &&
    a.end.kind === b.end.kind &&
    (a.end.kind === 'never' ||
      (a.end.kind === 'count' && b.end.kind === 'count' && a.end.count === b.end.count) ||
      (a.end.kind === 'until' && b.end.kind === 'until' && a.end.until === b.end.until))
  );
}

// --- The contract's rule: {freq, interval, until, count}, which is always "from the start's own date". ---

type ContractRule = { freq: string; interval: number; until: string | null; count: number | null };
const FREQS = new Set<string>(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

export function fromContract(r: ContractRule | null, start: Date): Rule | null {
  if (!r || !FREQS.has(r.freq)) return null;
  const end: End =
    r.count !== null
      ? { kind: 'count', count: r.count }
      : r.until
        ? { kind: 'until', until: r.until }
        : { kind: 'never' };
  return {
    freq: r.freq as Freq,
    interval: r.interval,
    byDay: [weekdayOf(start)],
    // The contract's monthly rule is the start's day of the month, even when that day is the 31st.
    monthly: 'day',
    end,
  };
}

/** Whether `{freq, interval, until, count}` says the whole rule: daily, the start's weekday, the start's day, the start's date. */
export function expressible(rule: Rule, start: Date): boolean {
  if (rule.freq === 'WEEKLY') {
    const days = effectiveDays(rule, start);
    return days.length === 1;
  }
  if (rule.freq === 'MONTHLY') return rule.monthly === 'day';
  return true;
}

/** What the contract's `recurrence` carries of a rule (all of it when `expressible`, else the same step from the start). */
export function toContract(rule: Rule) {
  const base: { freq: Freq; interval: number; until?: string; count?: number } = {
    freq: rule.freq,
    interval: rule.interval,
  };
  if (rule.end.kind === 'count') base.count = rule.end.count;
  if (rule.end.kind === 'until') base.until = rule.end.until;
  return base;
}

// --- The full rule on the wire (`calendar.setEventRecurrence`), with BYDAY and BYMONTHDAY. ---

export type WireRule = {
  freq: Freq;
  interval: number;
  byDay?: { n: number | null; day: Weekday }[];
  byMonthDay?: number[];
  count?: number | null;
  until?: string | null;
};

export function toWire(rule: Rule, start: Date): WireRule {
  const w: WireRule = { freq: rule.freq, interval: rule.interval };
  if (rule.freq === 'WEEKLY') w.byDay = effectiveDays(rule, start).map((day) => ({ n: null, day }));
  if (rule.freq === 'MONTHLY') {
    if (rule.monthly === 'day') w.byMonthDay = [start.getUTCDate()];
    else w.byDay = [{ n: rule.monthly === 'last' ? -1 : nthOf(start), day: weekdayOf(start) }];
  }
  if (rule.end.kind === 'count') w.count = rule.end.count;
  if (rule.end.kind === 'until') w.until = rule.end.until;
  return w;
}

/** The editor's rule for a wire rule, or null when the rule says something the editor cannot show without changing it. */
export function fromWire(w: WireRule | null, start: Date): Rule | null {
  if (!w || !FREQS.has(w.freq)) return null;
  const end: End =
    w.count != null
      ? { kind: 'count', count: w.count }
      : w.until
        ? { kind: 'until', until: w.until }
        : { kind: 'never' };
  const rule = (patch: Partial<Rule>): Rule => ({
    ...newRule(w.freq, start),
    interval: w.interval,
    end,
    ...patch,
  });
  const days = w.byDay ?? [];
  const monthDays = w.byMonthDay ?? [];
  switch (w.freq) {
    case 'DAILY':
    case 'YEARLY':
      return days.length === 0 && monthDays.length === 0 ? rule({}) : null;
    case 'WEEKLY': {
      if (monthDays.length > 0 || days.length === 0 || days.some((d) => d.n !== null)) return null;
      const set = days.map((d) => d.day);
      // A rule whose first day is not the start's would not have its start as an occurrence.
      if (!set.includes(weekdayOf(start))) return null;
      return rule({ byDay: WEEKDAYS.filter((d) => set.includes(d)) });
    }
    case 'MONTHLY': {
      if (monthDays.length === 1 && days.length === 0) {
        return monthDays[0] === start.getUTCDate() ? rule({ monthly: 'day' }) : null;
      }
      if (monthDays.length === 0 && days.length === 1) {
        const d = days[0];
        if (!d || d.day !== weekdayOf(start)) return null;
        if (d.n === -1) return isLastOf(start) ? rule({ monthly: 'last' }) : null;
        return d.n === nthOf(start) && d.n >= 1 && d.n <= 4 ? rule({ monthly: 'nth' }) : null;
      }
      return null;
    }
    default:
      return null;
  }
}

// --- French. ---

const DAY_NAMES: Record<Weekday, string> = {
  MO: 'lundi',
  TU: 'mardi',
  WE: 'mercredi',
  TH: 'jeudi',
  FR: 'vendredi',
  SA: 'samedi',
  SU: 'dimanche',
};
export const dayName = (d: Weekday): string => DAY_NAMES[d];
export const ordinals = ['', 'premier', 'deuxième', 'troisième', 'quatrième'];

function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} et ${items[items.length - 1]}`;
}

function dayOfMonth(n: number): string {
  return n === 1 ? '1er' : String(n);
}

/** "Toutes les 2 semaines le lundi et le jeudi, 10 fois": the rule in words. */
export function describe(rule: Rule, start: Date): string {
  const n = rule.interval;
  let text: string;
  switch (rule.freq) {
    case 'DAILY':
      text = n === 1 ? 'Tous les jours' : `Tous les ${n} jours`;
      break;
    case 'WEEKLY': {
      const days = effectiveDays(rule, start);
      const every = n === 1 ? 'Toutes les semaines' : `Toutes les ${n} semaines`;
      const workdays = days.join() === 'MO,TU,WE,TH,FR';
      if (n === 1 && days.length === 7) text = 'Tous les jours';
      else if (workdays) text = `${every} du lundi au vendredi`;
      else text = `${every} ${list(days.map((d) => `le ${DAY_NAMES[d]}`))}`;
      break;
    }
    case 'MONTHLY': {
      const every = n === 1 ? 'Tous les mois' : `Tous les ${n} mois`;
      if (rule.monthly === 'day') text = `${every} le ${dayOfMonth(start.getUTCDate())}`;
      else {
        const wd = weekdayOf(start);
        const nth = rule.monthly === 'last' ? 'dernier' : (ordinals[nthOf(start)] ?? '');
        text = `${every} le ${nth} ${DAY_NAMES[wd]}`;
      }
      break;
    }
    default: {
      const date = new Intl.DateTimeFormat('fr', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(
        start,
      );
      const every = n === 1 ? 'Tous les ans' : `Tous les ${n} ans`;
      text = `${every} le ${date.replace(/^1 /, '1er ')}`;
    }
  }
  if (rule.end.kind === 'count') text += `, ${rule.end.count} fois`;
  if (rule.end.kind === 'until') {
    const until = parseIsoDay(rule.end.until);
    if (until)
      text += `, jusqu'au ${new Intl.DateTimeFormat('fr', {
        timeZone: 'UTC',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
        .format(until)
        .replace(/^1 /, '1er ')}`;
  }
  return text;
}

/** The last day of the series before `day`: what "this and the following" cuts the old series at. */
export function dayBefore(day: string): string | null {
  const d = parseIsoDay(day);
  return d ? isoDay(addDays(d, -1)) : null;
}
