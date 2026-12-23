// Answering a message (specs/api/chat.md#replies): the line above a reply and the bar above the field.
import { defineStrings } from '../../../i18n/core.ts';

export const tr = defineStrings('screens.chat.reply.moreStrings.tr', {
  /** Before the name, in the bar. */
  to: 'Réponse à',
  cancel: 'Annuler la réponse',
  open: (name: string, start: string) => `En réponse à ${name}${start && ` : ${start}`}`,
  file: 'Pièce jointe',
  voice: 'Message vocal',
  gone: 'Le message auquel vous répondiez n’existe plus. Votre texte est gardé.',
});
