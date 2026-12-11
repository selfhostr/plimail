import type { Shape } from '../../i18n/core.ts';
import type { tf as frTf } from './moreStrings.ts';

export const tf: Shape<typeof frTf> = {
  undo: 'Annulla modifica',
  redo: 'Ripeti modifica',
  font: 'Carattere',
  fontDefault: 'Carattere predefinito',
  size: 'Dimensione del testo',
  sizeSmall: 'Piccolo',
  sizeNormal: 'Normale',
  sizeLarge: 'Grande',
  sizeHuge: 'Enorme',
  align: 'Allineamento',
  alignLeft: 'Allinea a sinistra',
  alignCenter: 'Centra',
  alignRight: 'Allinea a destra',
  alignJustify: 'Giustifica',
  bulletList: 'Elenco puntato',
  indentLess: 'Riduci rientro',
  indentMore: 'Aumenta rientro',
  more: 'Altra formattazione',
  strike: 'Barrato',
  clearFormat: 'Cancella formattazione',
  shift: 'Maiusc',
};
