import type { Shape } from '../../../i18n/core.ts';
import type { am as fr } from './strings.ts';

export const am: Shape<typeof fr> = {
  menu: (who: string) => `Adresse von ${who}`,
  copy: 'Adresse kopieren',
  copied: 'Adresse kopiert',
  copyFailed: 'Die Adresse konnte nicht kopiert werden.',
  write: 'Schreiben an…',
  everyone: 'Alle Empfänger',
};
