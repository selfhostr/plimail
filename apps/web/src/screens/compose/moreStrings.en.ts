import type { Shape } from '../../i18n/core.ts';
import type { tf as frTf } from './moreStrings.ts';

export const tf: Shape<typeof frTf> = {
  undo: 'Undo edit',
  redo: 'Redo edit',
  font: 'Font',
  fontDefault: 'Default font',
  size: 'Text size',
  sizeSmall: 'Small',
  sizeNormal: 'Normal',
  sizeLarge: 'Large',
  sizeHuge: 'Huge',
  align: 'Alignment',
  alignLeft: 'Align left',
  alignCenter: 'Center',
  alignRight: 'Align right',
  alignJustify: 'Justify',
  bulletList: 'Bulleted list',
  indentLess: 'Decrease indent',
  indentMore: 'Increase indent',
  more: 'More formatting',
  strike: 'Strikethrough',
  clearFormat: 'Clear formatting',
  shift: 'Shift',
};
