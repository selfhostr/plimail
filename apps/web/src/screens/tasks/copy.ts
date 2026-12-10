// A task's repeat rule in words (recurrence.ts).
import { defineStrings } from '../../i18n/core.ts';

export const tk = defineStrings('screens.tasks.copy.tk', {
  customRepeat: 'Répétition personnalisée',
  dayNames: {
    MO: 'lundi',
    TU: 'mardi',
    WE: 'mercredi',
    TH: 'jeudi',
    FR: 'vendredi',
    SA: 'samedi',
    SU: 'dimanche',
  },
  everyWorkday: 'Chaque jour ouvré',
  /** « Chaque lundi et mardi » */
  everyDays: (names: string[]) => `Chaque ${names.join(', ').replace(/, ([^,]*)$/, ' et $1')}`,
  /** « Toutes les 2 semaines : lundi, jeudi » */
  everyWeeksOn: (n: number, names: string[]) => `Toutes les ${n} semaines : ${names.join(', ')}`,
  every: {
    DAILY: (n: number) => (n === 1 ? 'Chaque jour' : `Tous les ${n} jours`),
    WEEKLY: (n: number) => (n === 1 ? 'Chaque semaine' : `Toutes les ${n} semaines`),
    MONTHLY: (n: number) => (n === 1 ? 'Chaque mois' : `Tous les ${n} mois`),
    YEARLY: (n: number) => (n === 1 ? 'Chaque année' : `Tous les ${n} ans`),
  },
});
