import type { Shape } from '../../../i18n/core.ts';
import type { at as fr } from './strings.ts';

export const at: Shape<typeof fr> = {
  count: (n: number) => (n === 1 ? '1 Anhang' : `${n} Anhänge`),
  jump: (n: number) => (n === 1 ? '1 Anhang, zur Datei springen' : `${n} Anhänge, zu den Dateien springen`),
  downloadAll: 'Alle herunterladen',
  download: 'Herunterladen',
  openApart: 'Separat öffnen',
  downloadName: (name: string) => `${name} herunterladen`,
  openApartName: (name: string) => `${name} in einem neuen Tab öffnen`,
  more: (n: number) => `+ ${n} weitere`,
  fewer: 'Weniger anzeigen',
  strip: 'Kurzwahl zu den Dateien',
  preview: (name: string) => `Vorschau von ${name}`,
};
