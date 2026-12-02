// What is shown but not offered yet: a disabled control says so, in its text or on hover, instead of doing
// nothing when clicked.
import { t } from '../strings.ts';
import s from './Soon.module.css';

/** The "Bientôt" tag after the label of a disabled menu item or row. */
export function SoonTag() {
  return <span className={s.tag}>{t.soon}</span>;
}
