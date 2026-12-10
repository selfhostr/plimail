// A task's repeat rule (RFC 5545 RRULE) as the detail panel edits it: a frequency, an interval and, for a
// weekly rule, the days. Any rule outside that (COUNT, UNTIL, BYMONTHDAY, ...) is `unsupported`: the panel
// shows it and leaves it alone, so a task made elsewhere never loses what the panel cannot express.
import { tk } from './copy.ts';

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type Day = (typeof DAYS)[number];
export type Rule = { freq: Freq; interval: number; byday: Day[] };

export const WORKDAYS: Day[] = ['MO', 'TU', 'WE', 'TH', 'FR'];

const FREQS: readonly string[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

/** `null` for no rule, `'unsupported'` for a rule the panel cannot express. */
export function parseRule(rrule: string | null): Rule | null | 'unsupported' {
  if (!rrule?.trim()) return null;
  const parts = new Map<string, string>();
  for (const part of rrule.replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = part.split('=');
    if (!k || v === undefined) return 'unsupported';
    parts.set(k.toUpperCase(), v.toUpperCase());
  }
  for (const k of parts.keys()) if (k !== 'FREQ' && k !== 'INTERVAL' && k !== 'BYDAY') return 'unsupported';
  const freq = parts.get('FREQ');
  if (!freq || !FREQS.includes(freq)) return 'unsupported';
  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
  if (!Number.isInteger(interval) || interval < 1) return 'unsupported';
  const byday = parts.get('BYDAY') ? (parts.get('BYDAY') as string).split(',') : [];
  if (byday.some((d) => !(DAYS as readonly string[]).includes(d))) return 'unsupported';
  if (byday.length > 0 && freq !== 'WEEKLY') return 'unsupported';
  const days = DAYS.filter((d) => byday.includes(d));
  return { freq: freq as Freq, interval, byday: days };
}

export function formatRule(rule: Rule): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byday.length > 0) parts.push(`BYDAY=${DAYS.filter((d) => rule.byday.includes(d)).join(',')}`);
  return parts.join(';');
}

export type RepeatKind = 'none' | 'daily' | 'weekly' | 'monthly' | 'custom' | 'unsupported';

/** Which entry of the "Répétition" menu a rule is. */
export function repeatKind(rrule: string | null): RepeatKind {
  const rule = parseRule(rrule);
  if (rule === null) return 'none';
  if (rule === 'unsupported') return 'unsupported';
  if (rule.interval !== 1) return 'custom';
  if (rule.freq === 'DAILY') return 'daily';
  if (rule.freq === 'WEEKLY' && rule.byday.length <= 1) return 'weekly';
  if (rule.freq === 'MONTHLY') return 'monthly';
  return 'custom';
}

/** « Chaque lundi », « Toutes les 2 semaines », « Chaque jour ouvré ». */
export function ruleLabel(rrule: string | null): string | null {
  const rule = parseRule(rrule);
  if (rule === null) return null;
  if (rule === 'unsupported') return tk.customRepeat;
  const days = rule.byday;
  if (rule.freq === 'WEEKLY' && days.length > 0) {
    const names = days.map((d) => tk.dayNames[d]);
    const every = days.length === WORKDAYS.length && WORKDAYS.every((d) => days.includes(d));
    if (rule.interval === 1) return every ? tk.everyWorkday : tk.everyDays(names);
    return tk.everyWeeksOn(rule.interval, names);
  }
  return tk.every[rule.freq](rule.interval);
}
