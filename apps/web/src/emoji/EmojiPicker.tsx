// The emoji picker: emoji-mart (MIT) with the full Unicode list in the system's own colour emoji, categories,
// search, skin tones and the ones used most. It and its data (~430 kB) load when a picker is first opened,
// not with the page: import this file only through `lazy`.
import { useEffect, useRef, useState } from 'react';
import { t } from '../strings.ts';
import s from './EmojiPicker.module.css';

type Props = { onPick: (emoji: string) => void };

function themeOf(): 'light' | 'dark' | 'auto' {
  const set = document.documentElement.dataset.theme;
  return set === 'dark' || set === 'light' ? set : 'auto';
}

export default function EmojiPicker({ onPick }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const parent = host.current;
    let node: Node | undefined;
    let live = true;
    void Promise.all([
      import('emoji-mart'),
      import('@emoji-mart/data/sets/15/native.json'),
      import('@emoji-mart/data/i18n/fr.json'),
    ]).then(
      ([{ Picker }, data, i18n]) => {
        if (!live || !parent) return;
        node = new Picker({
          data: data.default,
          i18n: i18n.default,
          locale: 'fr',
          set: 'native',
          theme: themeOf(),
          autoFocus: true,
          previewPosition: 'none',
          skinTonePosition: 'search',
          navPosition: 'top',
          emojiButtonSize: 34,
          emojiSize: 22,
          perLine: 9,
          maxFrequentRows: 2,
          onEmojiSelect: (e: { native: string }) => pick.current(e.native),
        }) as unknown as Node;
        parent.appendChild(node);
      },
      () => setFailed(true),
    );
    return () => {
      live = false;
      node?.parentNode?.removeChild(node);
    };
  }, []);

  return (
    <div ref={host} className={s.host}>
      {failed ? <p className={s.failed}>{t.composer.emojiFailed}</p> : null}
    </div>
  );
}
