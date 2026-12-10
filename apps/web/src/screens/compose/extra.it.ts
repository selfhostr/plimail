import type { Shape } from '../../i18n/core.ts';
import type { cq as fr } from './extra.ts';

export const cq: Shape<typeof fr> = {
  replyHead: (date: string, sender: string) => `Il ${date}, ${sender} ha scritto:`,
  forwardTitle: '---------- Messaggio inoltrato ----------',
  from: (sender: string) => `Da: ${sender}`,
  date: (date: string) => `Data: ${date}`,
  subject: (subject: string) => `Oggetto: ${subject}`,
  to: (to: string) => `A: ${to}`,
};
