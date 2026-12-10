// The lines a reply or a forward writes into the quoted original (reply.ts).
import { defineStrings } from '../../i18n/core.ts';

export const cq = defineStrings('screens.compose.extra.cq', {
  /** « Le 1 décembre 2026 à 10:00, Ann <ann@example.org> a écrit : » */
  replyHead: (date: string, sender: string) => `Le ${date}, ${sender} a écrit :`,
  forwardTitle: '---------- Message transféré ----------',
  from: (sender: string) => `De : ${sender}`,
  date: (date: string) => `Date : ${date}`,
  subject: (subject: string) => `Objet : ${subject}`,
  to: (to: string) => `À : ${to}`,
});
