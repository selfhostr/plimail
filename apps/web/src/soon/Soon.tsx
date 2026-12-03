// What is shown but not offered yet: a disabled control says so in its own text, instead of doing
// nothing when clicked.
import { t } from '../strings.ts';
import s from './Soon.module.css';

/** The "Bientôt" tag after the label of a disabled menu item or row. */
export function SoonTag() {
  // The space keeps the label and the tag two words for a screen reader.
  return (
    <>
      {' '}
      <span className={s.tag}>{t.soon}</span>
    </>
  );
}
