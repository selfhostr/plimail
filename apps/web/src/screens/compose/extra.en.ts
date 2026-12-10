import type { Shape } from '../../i18n/core.ts';
import type { cq as fr } from './extra.ts';

export const cq: Shape<typeof fr> = {
  replyHead: (date: string, sender: string) => `On ${date}, ${sender} wrote:`,
  forwardTitle: '---------- Forwarded message ----------',
  from: (sender: string) => `From: ${sender}`,
  date: (date: string) => `Date: ${date}`,
  subject: (subject: string) => `Subject: ${subject}`,
  to: (to: string) => `To: ${to}`,
};
