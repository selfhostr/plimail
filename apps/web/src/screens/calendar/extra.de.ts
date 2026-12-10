import type { Shape } from '../../i18n/core.ts';
import type { tx as fr } from './extra.ts';

export const tx: Shape<typeof fr> = {
  repeat: 'Wiederholung',
  dayNames: {
    MO: 'Montag',
    TU: 'Dienstag',
    WE: 'Mittwoch',
    TH: 'Donnerstag',
    FR: 'Freitag',
    SA: 'Samstag',
    SU: 'Sonntag',
  },
  ordinals: ['', 'ersten', 'zweiten', 'dritten', 'vierten'],
  last: 'letzten',
  describe: {
    daily: (n: number) => (n === 1 ? 'Jeden Tag' : `Alle ${n} Tage`),
    weekly: (n: number) => (n === 1 ? 'Jede Woche' : `Alle ${n} Wochen`),
    workdays: (every: string) => `${every} von Montag bis Freitag`,
    onDays: (names: string[]) =>
      `am ${names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}`}`,
    monthly: (n: number) => (n === 1 ? 'Jeden Monat' : `Alle ${n} Monate`),
    monthlyDay: (every: string, day: string) => `${every} am ${day}`,
    monthlyNth: (every: string, nth: string, day: string) => `${every} am ${nth} ${day}`,
    yearly: (n: number) => (n === 1 ? 'Jedes Jahr' : `Alle ${n} Jahre`),
    yearlyOn: (every: string, date: string) => `${every} am ${date}`,
    times: (n: number) => `, ${n}-mal`,
    until: (date: string) => `, bis ${date}`,
    dayOfMonth: (n: number) => `${n}.`,
    date: (formatted: string) => formatted,
  },
};
