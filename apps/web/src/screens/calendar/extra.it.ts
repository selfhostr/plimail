import type { Shape } from '../../i18n/core.ts';
import type { tx as fr } from './extra.ts';

export const tx: Shape<typeof fr> = {
  repeat: 'Ripetizione',
  dayNames: {
    MO: 'lunedì',
    TU: 'martedì',
    WE: 'mercoledì',
    TH: 'giovedì',
    FR: 'venerdì',
    SA: 'sabato',
    SU: 'domenica',
  },
  ordinals: ['', 'primo', 'secondo', 'terzo', 'quarto'],
  last: 'ultimo',
  describe: {
    daily: (n: number) => (n === 1 ? 'Ogni giorno' : `Ogni ${n} giorni`),
    weekly: (n: number) => (n === 1 ? 'Ogni settimana' : `Ogni ${n} settimane`),
    workdays: (every: string) => `${every} dal lunedì al venerdì`,
    onDays: (names: string[]) => {
      const items = names.map((name) => `il ${name}`);
      return items.length <= 1
        ? items.join('')
        : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
    },
    monthly: (n: number) => (n === 1 ? 'Ogni mese' : `Ogni ${n} mesi`),
    monthlyDay: (every: string, day: string) => `${every} il ${day}`,
    monthlyNth: (every: string, nth: string, day: string) => `${every} il ${nth} ${day}`,
    yearly: (n: number) => (n === 1 ? 'Ogni anno' : `Ogni ${n} anni`),
    yearlyOn: (every: string, date: string) => `${every} il ${date}`,
    times: (n: number) => `, ${n} ${n === 1 ? 'volta' : 'volte'}`,
    until: (date: string) => `, fino al ${date}`,
    dayOfMonth: (n: number) => (n === 1 ? '1º' : `${n}`),
    date: (formatted: string) => formatted,
  },
};
