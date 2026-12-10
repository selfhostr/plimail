import type { Shape } from '../../i18n/core.ts';
import type { tk as fr } from './copy.ts';

export const tk: Shape<typeof fr> = {
  customRepeat: 'Benutzerdefinierte Wiederholung',
  dayNames: {
    MO: 'Montag',
    TU: 'Dienstag',
    WE: 'Mittwoch',
    TH: 'Donnerstag',
    FR: 'Freitag',
    SA: 'Samstag',
    SU: 'Sonntag',
  },
  everyWorkday: 'Jeden Werktag',
  everyDays: (names: string[]) => `Jeden ${names.join(', ').replace(/, ([^,]*)$/, ' und $1')}`,
  everyWeeksOn: (n: number, names: string[]) => `Alle ${n} Wochen: ${names.join(', ')}`,
  every: {
    DAILY: (n: number) => (n === 1 ? 'Jeden Tag' : `Alle ${n} Tage`),
    WEEKLY: (n: number) => (n === 1 ? 'Jede Woche' : `Alle ${n} Wochen`),
    MONTHLY: (n: number) => (n === 1 ? 'Jeden Monat' : `Alle ${n} Monate`),
    YEARLY: (n: number) => (n === 1 ? 'Jedes Jahr' : `Alle ${n} Jahre`),
  },
};
