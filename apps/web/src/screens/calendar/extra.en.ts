import type { Shape } from '../../i18n/core.ts';
import type { tx as fr } from './extra.ts';

const suffix = (n: number) => {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
};

export const tx: Shape<typeof fr> = {
  repeat: 'Repeat',
  dayNames: {
    MO: 'Monday',
    TU: 'Tuesday',
    WE: 'Wednesday',
    TH: 'Thursday',
    FR: 'Friday',
    SA: 'Saturday',
    SU: 'Sunday',
  },
  ordinals: ['', 'first', 'second', 'third', 'fourth'],
  last: 'last',
  describe: {
    daily: (n: number) => (n === 1 ? 'Every day' : `Every ${n} days`),
    weekly: (n: number) => (n === 1 ? 'Every week' : `Every ${n} weeks`),
    workdays: (every: string) => `${every} from Monday to Friday`,
    onDays: (names: string[]) =>
      `on ${names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}`,
    monthly: (n: number) => (n === 1 ? 'Every month' : `Every ${n} months`),
    monthlyDay: (every: string, day: string) => `${every} on the ${day}`,
    monthlyNth: (every: string, nth: string, day: string) => `${every} on the ${nth} ${day}`,
    yearly: (n: number) => (n === 1 ? 'Every year' : `Every ${n} years`),
    yearlyOn: (every: string, date: string) => `${every} on ${date}`,
    times: (n: number) => `, ${n} ${n === 1 ? 'time' : 'times'}`,
    until: (date: string) => `, until ${date}`,
    dayOfMonth: suffix,
    date: (formatted: string) => formatted,
  },
};
