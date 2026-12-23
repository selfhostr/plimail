import type { Shape } from '../../../i18n/core.ts';
import type { tr as fr } from './moreStrings.ts';

export const tr: Shape<typeof fr> = {
  to: 'Risposta a',
  cancel: 'Annulla la risposta',
  open: (name: string, start: string) => `In risposta a ${name}${start && `: ${start}`}`,
  file: 'Allegato',
  voice: 'Messaggio vocale',
  gone: 'Il messaggio a cui stava rispondendo non esiste più. Il testo è conservato.',
};
