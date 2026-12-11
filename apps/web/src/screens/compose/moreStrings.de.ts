import type { Shape } from '../../i18n/core.ts';
import type { tf as frTf } from './moreStrings.ts';

export const tf: Shape<typeof frTf> = {
  undo: 'Bearbeitung rückgängig',
  redo: 'Bearbeitung wiederholen',
  font: 'Schriftart',
  fontDefault: 'Standardschrift',
  size: 'Schriftgröße',
  sizeSmall: 'Klein',
  sizeNormal: 'Normal',
  sizeLarge: 'Groß',
  sizeHuge: 'Sehr groß',
  align: 'Ausrichtung',
  alignLeft: 'Linksbündig',
  alignCenter: 'Zentriert',
  alignRight: 'Rechtsbündig',
  alignJustify: 'Blocksatz',
  bulletList: 'Aufzählung',
  indentLess: 'Einzug verkleinern',
  indentMore: 'Einzug vergrößern',
  more: 'Weitere Formatierung',
  strike: 'Durchgestrichen',
  clearFormat: 'Formatierung entfernen',
  shift: 'Umschalt',
};
