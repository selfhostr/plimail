import type { Shape } from '../../../i18n/core.ts';
import type { tr as fr } from './moreStrings.ts';

export const tr: Shape<typeof fr> = {
  to: 'Antwort an',
  cancel: 'Antwort abbrechen',
  open: (name: string, start: string) => `Antwort an ${name}${start && `: ${start}`}`,
  file: 'Anhang',
  voice: 'Sprachnachricht',
  gone: 'Die Nachricht, auf die Sie antworten, gibt es nicht mehr. Ihr Text bleibt erhalten.',
};
