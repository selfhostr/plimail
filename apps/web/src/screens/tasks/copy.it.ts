import type { Shape } from '../../i18n/core.ts';
import type { tk as fr } from './copy.ts';

export const tk: Shape<typeof fr> = {
  customRepeat: 'Ripetizione personalizzata',
  dayNames: {
    MO: 'Lunedì',
    TU: 'Martedì',
    WE: 'Mercoledì',
    TH: 'Giovedì',
    FR: 'Venerdì',
    SA: 'Sabato',
    SU: 'Domenica',
  },
  everyWorkday: 'Ogni giorno feriale',
  everyDays: (names: string[]) =>
    `Ogni ${names
      .join(', ')
      .replace(/, ([^,]*)$/, ' e $1')
      .toLowerCase()}`,
  everyWeeksOn: (n: number, names: string[]) => `Ogni ${n} settimane: ${names.join(', ').toLowerCase()}`,
  every: {
    DAILY: (n: number) => (n === 1 ? 'Ogni giorno' : `Ogni ${n} giorni`),
    WEEKLY: (n: number) => (n === 1 ? 'Ogni settimana' : `Ogni ${n} settimane`),
    MONTHLY: (n: number) => (n === 1 ? 'Ogni mese' : `Ogni ${n} mesi`),
    YEARLY: (n: number) => (n === 1 ? 'Ogni anno' : `Ogni ${n} anni`),
  },
};
