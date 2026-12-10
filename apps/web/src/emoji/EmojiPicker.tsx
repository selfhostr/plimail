// The emoji picker: emoji-mart (MIT) with the full Unicode list in the system's own colour emoji, categories,
// search, skin tones and the ones used most. It and its data (~430 kB) load when a picker is first opened,
// not with the page: import this file only through `lazy`.
import { useEffect, useRef, useState } from 'react';
import { currentLanguage } from '../i18n/core.ts';
import type { Language } from '../i18n/languages.ts';
import { t } from '../strings.ts';
import s from './EmojiPicker.module.css';

type Props = { onPick: (emoji: string) => void };

/** emoji-mart's own words (category names, search) in the language in force: one small file per language. */
const labels: Record<Language, () => Promise<{ default: unknown }>> = {
  fr: () => import('@emoji-mart/data/i18n/fr.json'),
  en: () => import('@emoji-mart/data/i18n/en.json'),
  de: () => import('@emoji-mart/data/i18n/de.json'),
  es: () => import('@emoji-mart/data/i18n/es.json'),
  it: () => import('@emoji-mart/data/i18n/it.json'),
  'pt-BR': () => import('@emoji-mart/data/i18n/pt.json'),
  pl: () => import('@emoji-mart/data/i18n/pl.json'),
  cs: () => import('@emoji-mart/data/i18n/cs.json'),
  ru: () => import('@emoji-mart/data/i18n/ru.json'),
  ko: () => import('@emoji-mart/data/i18n/ko.json'),
  'zh-CN': () => import('@emoji-mart/data/i18n/zh.json'),
};
const emojiLocale = (l: Language): string => (l === 'pt-BR' ? 'pt' : l === 'zh-CN' ? 'zh' : l);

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
    const language = currentLanguage();
    void Promise.all([
      import('emoji-mart'),
      import('@emoji-mart/data/sets/15/native.json'),
      labels[language](),
    ]).then(
      ([{ Picker }, data, i18n]) => {
        if (!live || !parent) return;
        node = new Picker({
          data: data.default,
          i18n: i18n.default,
          locale: emojiLocale(language),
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
