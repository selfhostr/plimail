import type { Shape } from '../../../i18n/core.ts';
import type { at as fr } from './strings.ts';

export const at: Shape<typeof fr> = {
  count: (n: number) => (n === 1 ? '1 allegato' : `${n} allegati`),
  jump: (n: number) => (n === 1 ? '1 allegato, vai al file' : `${n} allegati, vai ai file`),
  downloadAll: 'Scarica tutto',
  download: 'Scarica',
  openApart: 'Apri a parte',
  downloadName: (name: string) => `Scarica ${name}`,
  openApartName: (name: string) => `Apri ${name} in una nuova scheda`,
  more: (n: number) => `+ ${n} altri`,
  fewer: 'Mostra meno',
  strip: 'Scorciatoie ai file',
  preview: (name: string) => `Anteprima di ${name}`,
};
