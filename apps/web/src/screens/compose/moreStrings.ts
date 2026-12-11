// The strings of the formatting bar, apart from strings.ts: only the editor's chunk needs them, not the first screen.
import { defineStrings } from '../../i18n/core.ts';

/** The formatting bar at the foot of the window (Formatting.tsx). */
export const tf = defineStrings('screens.compose.moreStrings.tf', {
  undo: 'Annuler la modification',
  redo: 'Rétablir la modification',
  font: 'Police',
  fontDefault: 'Police par défaut',
  size: 'Taille du texte',
  sizeSmall: 'Petit',
  sizeNormal: 'Normal',
  sizeLarge: 'Grand',
  sizeHuge: 'Très grand',
  align: 'Alignement',
  alignLeft: 'Aligner à gauche',
  alignCenter: 'Centrer',
  alignRight: 'Aligner à droite',
  alignJustify: 'Justifier',
  bulletList: 'Liste à puces',
  indentLess: 'Diminuer le retrait',
  indentMore: 'Augmenter le retrait',
  more: 'Plus de mise en forme',
  strike: 'Barré',
  clearFormat: 'Effacer la mise en forme',
  shift: 'Maj',
});
