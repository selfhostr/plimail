import type { Shape } from '../../../i18n/core.ts';
import type { am as fr } from './strings.ts';

export const am: Shape<typeof fr> = {
  menu: (who: string) => `Indirizzo di ${who}`,
  copy: "Copia l'indirizzo",
  copied: 'Indirizzo copiato',
  copyFailed: "Impossibile copiare l'indirizzo.",
  write: 'Scrivi a…',
  everyone: 'Tutti i destinatari',
};
