// The quick-add field takes a title and, at its end, what the user says about when and how often:
// « Rappeler Marc demain 10h », « Appeler le 12 », « Poubelles chaque lundi », « Facture dans 3 jours ».
// Only the end of the text is read, and only the forms below, so that a title is never cut by a guess; the
// screen shows what was understood before anything is created. Dates are local (the user's zone): every
// date is built from local fields, so a daylight-saving change moves nothing.
import { dayLabel } from '../../shell/when.ts';
import { dueInput } from './model.ts';
import { DAYS, type Day, formatRule, parseRule, ruleLabel, WORKDAYS } from './recurrence.ts';

export type Due = ReturnType<typeof dueInput>;

export type QuickAdd = {
  summary: string;
  due: Due | null;
  /** A repeat rule, `null` when the text names none. */
  rrule: string | null;
  /** The words taken for a date or a repeat, as typed; `null` when none. */
  matched: string | null;
};

const WORDS: Record<string, number> = {
  un: 1,
  une: 1,
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  six: 6,
  sept: 7,
  huit: 8,
  neuf: 9,
  dix: 10,
  onze: 11,
  douze: 12,
};

const WEEKDAYS: Record<string, number> = {
  dimanche: 0,
  lundi: 1,
  mardi: 2,
  mercredi: 3,
  jeudi: 4,
  vendredi: 5,
  samedi: 6,
};
const WEEKDAY = 'lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche';
const CODE_OF_WEEKDAY: Record<string, Day> = {
  lundi: 'MO',
  mardi: 'TU',
  mercredi: 'WE',
  jeudi: 'TH',
  vendredi: 'FR',
  samedi: 'SA',
  dimanche: 'SU',
};

const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];
const MONTH_RE =
  'janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre';

function monthIndex(name: string): number {
  const n = name.toLowerCase().replace('é', 'e').replace('û', 'u');
  return MONTHS.findIndex((m) => m.replace('é', 'e').replace('û', 'u') === n);
}

const NUMBER = `\\d+|${Object.keys(WORDS).join('|')}`;
const count = (s: string): number => WORDS[s.toLowerCase()] ?? Number(s);

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const daysIn = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

/** `n` months on, the day kept when the month has it and clamped to its last day otherwise. */
function addMonths(d: Date, n: number): Date {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  return new Date(
    first.getFullYear(),
    first.getMonth(),
    Math.min(d.getDate(), daysIn(first.getFullYear(), first.getMonth())),
  );
}

/** A real calendar date or `null` (31 février). */
function make(y: number, m: number, d: number): Date | null {
  const date = new Date(y, m, d);
  return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? date : null;
}

type Hit<T> = { index: number; value: T };

const flags = 'iu';
const end = (body: string) => new RegExp(`(?:^|\\s)(?:${body})\\s*$`, flags);

// --- the time of day -------------------------------------------------------------------------------------
const TIME = end(String.raw`(?:(?:à|a|vers)\s+)?(?:(\d{1,2})\s?h\s?(\d{2})?|(\d{1,2}):(\d{2})|(midi))`);

function readTime(text: string): Hit<{ h: number; m: number }> | null {
  const m = TIME.exec(text);
  if (!m) return null;
  const h = m[5] ? 12 : Number(m[1] ?? m[3]);
  const min = m[5] ? 0 : Number(m[2] ?? m[4] ?? 0);
  if (h > 23 || min > 59) return null;
  return { index: m.index, value: { h, m: min } };
}

// --- the day -----------------------------------------------------------------------------------------------
type DayRule = { re: RegExp; at: (m: RegExpExecArray, today: Date) => Date | null };

const DAY_RULES: DayRule[] = [
  { re: end(String.raw`(?:pour\s+)?aujourd['’]hui`), at: (_m, today) => today },
  { re: end(String.raw`(?:pour\s+)?apr[eè]s[- ]demain`), at: (_m, today) => addDays(today, 2) },
  { re: end(String.raw`(?:pour\s+)?demain`), at: (_m, today) => addDays(today, 1) },
  {
    // « jeudi » on a Thursday is next week's: a task for today says « aujourd'hui ».
    re: end(String.raw`(?:(?:pour|ce|le)\s+)?(${WEEKDAY})(?:\s+prochain)?`),
    at: (m, today) => {
      const wd = WEEKDAYS[(m[1] as string).toLowerCase()] as number;
      return addDays(today, ((wd - today.getDay() + 6) % 7) + 1);
    },
  },
  {
    re: end(String.raw`(?:dans|d'ici)\s+(${NUMBER})\s+(jours?|semaines?|mois|ans?)`),
    at: (m, today) => {
      const n = count(m[1] as string);
      const unit = (m[2] as string).toLowerCase();
      if (n < 1 || n > 999) return null;
      if (unit.startsWith('jour')) return addDays(today, n);
      if (unit.startsWith('semaine')) return addDays(today, 7 * n);
      return addMonths(today, unit === 'mois' ? n : 12 * n);
    },
  },
  {
    re: end(String.raw`(?:le\s+)?(1er|\d{1,2})\s+(${MONTH_RE})(?:\s+(\d{4}))?`),
    at: (m, today) => {
      const day = m[1] === '1er' ? 1 : Number(m[1]);
      const month = monthIndex(m[2] as string);
      if (m[3]) return make(Number(m[3]), month, day);
      const thisYear = make(today.getFullYear(), month, day);
      if (!thisYear) return null;
      return thisYear < today ? make(today.getFullYear() + 1, month, day) : thisYear;
    },
  },
  {
    // 12.12, 12/12/2026, 12.12.26: day first, as everywhere in Switzerland.
    re: end(String.raw`(?:le\s+)?(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?`),
    at: (m, today) => {
      const day = Number(m[1]);
      const month = Number(m[2]) - 1;
      if (m[3]) return make(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), month, day);
      const thisYear = make(today.getFullYear(), month, day);
      if (!thisYear) return null;
      return thisYear < today ? make(today.getFullYear() + 1, month, day) : thisYear;
    },
  },
  {
    // « le 12 » alone: this month if the 12th is still to come (or today), else the next month that has one.
    re: end(String.raw`le\s+(1er|\d{1,2})`),
    at: (m, today) => {
      const day = m[1] === '1er' ? 1 : Number(m[1]);
      for (let i = 0; i < 12; i++) {
        const month = new Date(today.getFullYear(), today.getMonth() + i, 1);
        const c = make(month.getFullYear(), month.getMonth(), day);
        if (c && c >= today) return c;
      }
      return null;
    },
  },
];

function readDay(text: string, today: Date): Hit<Date> | null {
  for (const rule of DAY_RULES) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const date = rule.at(m, today);
    if (date) return { index: m.index, value: date };
  }
  return null;
}

// --- the repeat ----------------------------------------------------------------------------------------------
const EVERY = String.raw`(?:chaque|tous\s+les|toutes\s+les)`;
const WORKDAY_RULE = end(String.raw`(?:${EVERY}\s+jours?\s+ouvr[ée]s?|en\s+semaine)`);
const WEEKDAY_RULE = end(String.raw`(?:chaque|tous\s+les)\s+(${WEEKDAY})s?`);
const UNIT_RULE = end(String.raw`${EVERY}\s+(?:(${NUMBER})\s+)?(jours?|semaines?|mois|ans?|ann[ée]es?)`);

function readRepeat(text: string): Hit<string> | null {
  const work = WORKDAY_RULE.exec(text);
  if (work) return { index: work.index, value: formatRule({ freq: 'WEEKLY', interval: 1, byday: WORKDAYS }) };
  const wd = WEEKDAY_RULE.exec(text);
  if (wd) {
    const day = CODE_OF_WEEKDAY[(wd[1] as string).toLowerCase()] as Day;
    return { index: wd.index, value: formatRule({ freq: 'WEEKLY', interval: 1, byday: [day] }) };
  }
  const unit = UNIT_RULE.exec(text);
  if (unit) {
    const word = (unit[2] as string).toLowerCase();
    const freq = word.startsWith('jour')
      ? 'DAILY'
      : word.startsWith('semaine')
        ? 'WEEKLY'
        : word === 'mois'
          ? 'MONTHLY'
          : 'YEARLY';
    const interval = unit[1] ? count(unit[1]) : 1;
    if (interval < 1 || interval > 999) return null;
    return { index: unit.index, value: formatRule({ freq, interval, byday: [] }) };
  }
  return null;
}

/** The first day a repeat falls on, from today: the next of its weekdays, else today. */
function firstOccurrence(rrule: string, today: Date): Date {
  const rule = parseRule(rrule);
  if (rule && rule !== 'unsupported' && rule.byday.length > 0) {
    const offsets = rule.byday.map((d) => (DAYS.indexOf(d) + 1 - today.getDay() + 7) % 7);
    return addDays(today, Math.min(...offsets));
  }
  return today;
}

// --- all together ----------------------------------------------------------------------------------------------
export function parseQuickAdd(input: string, now: Date): QuickAdd {
  const whole = input.trim();
  const today = startOfDay(now);
  let text = whole;
  let time: { h: number; m: number } | null = null;
  let day: Date | null = null;
  let rrule: string | null = null;

  // From the end, in whatever order they come: « jeudi 14h », « 14h jeudi », « chaque lundi à 9h ».
  for (let progress = true; progress; ) {
    progress = false;
    const t: Hit<{ h: number; m: number }> | null = time === null ? readTime(text) : null;
    if (t) {
      time = t.value;
      text = text.slice(0, t.index);
      progress = true;
    }
    const r: Hit<string> | null = rrule === null ? readRepeat(text) : null;
    if (r) {
      rrule = r.value;
      text = text.slice(0, r.index);
      progress = true;
    }
    const d: Hit<Date> | null = day === null ? readDay(text, today) : null;
    if (d) {
      day = d.value;
      text = text.slice(0, d.index);
      progress = true;
    }
  }

  // A title that is only a date stays a title: nothing was understood.
  if (!text.trim() || (time === null && day === null && rrule === null)) {
    return { summary: whole, due: null, rrule: null, matched: null };
  }
  const summary = text.trim();
  let date = day;
  if (!date && rrule) date = firstOccurrence(rrule, today);
  if (!date) {
    // A time alone is today's, or tomorrow's once it has passed.
    const { h, m } = time as { h: number; m: number };
    const passed = h * 60 + m <= now.getHours() * 60 + now.getMinutes();
    date = passed ? addDays(today, 1) : today;
  }
  const at = new Date(date);
  if (time) at.setHours(time.h, time.m, 0, 0);
  return {
    summary,
    due: dueInput(at, time !== null),
    rrule,
    matched: whole.slice(summary.length).trim() || null,
  };
}

/** What the preview says was understood: « Demain, 10:00 », « Chaque lundi ». Empty when nothing was. */
export function describeQuickAdd(parsed: QuickAdd, now: Date): string[] {
  const out: string[] = [];
  const { due } = parsed;
  if (due) {
    const [y, mo, d] = due.value.slice(0, 10).split('-').map(Number);
    const date = new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1);
    const label = dayLabel(date, now);
    const full = date.getFullYear() === now.getFullYear() ? label : `${label} ${date.getFullYear()}`;
    out.push(due.dateOnly ? full : `${full}, ${due.value.slice(11, 16)}`);
  }
  const repeat = ruleLabel(parsed.rrule);
  if (repeat) out.push(repeat);
  return out;
}
