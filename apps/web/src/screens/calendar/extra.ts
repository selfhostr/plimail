// What the recurrence editor says that moreStrings.ts does not: the weekday names, the rule in words, the select's label.
import { defineStrings } from '../../i18n/core.ts';

export const tx = defineStrings('screens.calendar.extra.tx', {
  repeat: 'Répétition',
  dayNames: {
    MO: 'lundi',
    TU: 'mardi',
    WE: 'mercredi',
    TH: 'jeudi',
    FR: 'vendredi',
    SA: 'samedi',
    SU: 'dimanche',
  },
  ordinals: ['', 'premier', 'deuxième', 'troisième', 'quatrième'],
  last: 'dernier',
  describe: {
    daily: (n: number) => (n === 1 ? 'Tous les jours' : `Tous les ${n} jours`),
    weekly: (n: number) => (n === 1 ? 'Toutes les semaines' : `Toutes les ${n} semaines`),
    workdays: (every: string) => `${every} du lundi au vendredi`,
    /** « le lundi et le jeudi » */
    onDays: (names: string[]) => {
      const items = names.map((name) => `le ${name}`);
      return items.length <= 1
        ? items.join('')
        : `${items.slice(0, -1).join(', ')} et ${items[items.length - 1]}`;
    },
    monthly: (n: number) => (n === 1 ? 'Tous les mois' : `Tous les ${n} mois`),
    monthlyDay: (every: string, day: string) => `${every} le ${day}`,
    monthlyNth: (every: string, nth: string, day: string) => `${every} le ${nth} ${day}`,
    yearly: (n: number) => (n === 1 ? 'Tous les ans' : `Tous les ${n} ans`),
    yearlyOn: (every: string, date: string) => `${every} le ${date}`,
    times: (n: number) => `, ${n} fois`,
    until: (date: string) => `, jusqu'au ${date}`,
    /** The day of the month in a rule: « 1er », then 2, 3… */
    dayOfMonth: (n: number) => (n === 1 ? '1er' : String(n)),
    /** A formatted date with its first day worded: « 1 décembre » → « 1er décembre ». */
    date: (formatted: string) => formatted.replace(/^1 /, '1er '),
  },
});
