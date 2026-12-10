import type { Shape } from '../../i18n/core.ts';
import type { cq as fr } from './extra.ts';

export const cq: Shape<typeof fr> = {
  replyHead: (date: string, sender: string) => `Am ${date} schrieb ${sender}:`,
  forwardTitle: '---------- Weitergeleitete Nachricht ----------',
  from: (sender: string) => `Von: ${sender}`,
  date: (date: string) => `Datum: ${date}`,
  subject: (subject: string) => `Betreff: ${subject}`,
  to: (to: string) => `An: ${to}`,
};
