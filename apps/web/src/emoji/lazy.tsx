// The emoji picker, loaded on the first click of its button. Its chunk can be gone from the server when the
// page is older than the last deploy: the picker then says it cannot load, instead of the error taking down
// the window a mail is being written in (a reload would lose what was typed since the last save).
import { lazy } from 'react';
import { t } from '../strings.ts';
import s from './EmojiPicker.module.css';

function Unavailable(_: { onPick: (emoji: string) => void }) {
  return <p className={s.failed}>{t.composer.emojiFailed}</p>;
}

export const EmojiPicker = lazy(() => import('./EmojiPicker.tsx').catch(() => ({ default: Unavailable })));
