import type { Shape } from '../../i18n/core.ts';
import type { tk as fr } from './copy.ts';

export const tk: Shape<typeof fr> = {
  customRepeat: 'Custom repeat',
  dayNames: {
    MO: 'Monday',
    TU: 'Tuesday',
    WE: 'Wednesday',
    TH: 'Thursday',
    FR: 'Friday',
    SA: 'Saturday',
    SU: 'Sunday',
  },
  everyWorkday: 'Every weekday',
  everyDays: (names: string[]) => `Every ${names.join(', ').replace(/, ([^,]*)$/, ' and $1')}`,
  everyWeeksOn: (n: number, names: string[]) => `Every ${n} weeks: ${names.join(', ')}`,
  every: {
    DAILY: (n: number) => (n === 1 ? 'Every day' : `Every ${n} days`),
    WEEKLY: (n: number) => (n === 1 ? 'Every week' : `Every ${n} weeks`),
    MONTHLY: (n: number) => (n === 1 ? 'Every month' : `Every ${n} months`),
    YEARLY: (n: number) => (n === 1 ? 'Every year' : `Every ${n} years`),
  },
};
