// The list's search field (docs/design/Main.dc.html, "Rechercher ⌘K"). Typing searches after a pause, Enter
// at once, Échap empties it; the query lives in the URL (`?q=`), which this follows when it changes elsewhere.
import { IconClose, IconSearch } from '@plimail/ui';
import { useEffect, useEffectEvent, useState } from 'react';
import { Button } from 'react-aria-components';
import s from '../screens/mail/MailScreen.module.css';
import { t } from '../strings.ts';

const PAUSE = 350;

export function SearchBox({ q, onSearch }: { q: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState(q);
  const [seen, setSeen] = useState(q);
  if (q !== seen) {
    setSeen(q);
    setText(q);
  }
  const search = useEffectEvent(onSearch);
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(() => search(text.trim()), PAUSE);
    return () => clearTimeout(timer);
  }, [text, q]);

  return (
    <search className={s.search}>
      <IconSearch />
      <input
        type="search"
        className={s.searchInput}
        aria-label={t.messages.search}
        placeholder={t.messages.search}
        value={text}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            search(text.trim());
          } else if (e.key === 'Escape' && text) {
            e.preventDefault();
            setText('');
            search('');
          }
        }}
      />
      {text ? (
        <Button
          className={s.searchClear}
          aria-label={t.search.clear}
          onPress={() => {
            setText('');
            search('');
          }}
        >
          <IconClose size="sm" />
        </Button>
      ) : (
        <span className={s.searchKey}>{t.messages.searchShortcut}</span>
      )}
    </search>
  );
}
