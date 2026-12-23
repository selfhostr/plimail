// The GIF picker of the composer: a search field and a grid of results read through the server's proxy
// (chat.gifSearch). An empty field shows what is trending. The composer shows the button only when the server
// says GIF search is on (`features.gifs` of chat.me: a provider key is set).
import type { ChatGif } from '@plimail/contract';
import { useEffect, useState } from 'react';
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { useGifSearch } from './api.ts';
import s from './Chat.module.css';
import { tc } from './strings.ts';

/** How long the field rests before a search goes out. */
const DEBOUNCE_MS = 300;

function GifGrid({ onPick }: { onPick: (gif: ChatGif) => void }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);
  const results = useGifSearch(q, true);
  const gifs = results.data?.gifs ?? [];
  return (
    <div className={s.gifPicker}>
      <input
        type="search"
        className={s.gifSearch}
        aria-label={tc.gifSearch}
        placeholder={tc.gifPlaceholder}
        value={text}
        // biome-ignore lint/a11y/noAutofocus: the field the popover was opened for
        autoFocus
        onChange={(e) => setText(e.target.value)}
      />
      <p className={s.gifHead}>{q ? tc.gifResults : tc.gifTrending}</p>
      {/* One height whatever the search brings, so the panel never moves under the pointer. */}
      <div className={s.gifResults}>
        {results.isError ? (
          <p className={s.gifNote}>{tc.gifError}</p>
        ) : results.isSuccess && gifs.length === 0 ? (
          <p className={s.gifNote}>{tc.gifNone}</p>
        ) : (
          <ul className={s.gifGrid} aria-label={tc.gifResults} aria-busy={results.isFetching}>
            {gifs.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  className={s.gifCell}
                  aria-label={tc.gifSend(g.title || g.id)}
                  onClick={() => onPick(g)}
                >
                  <img src={g.previewSrc} alt="" loading="lazy" className={s.gifCellImage} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function GifButton({ onPick }: { onPick: (gif: ChatGif) => void }) {
  return (
    <DialogTrigger>
      <Button className={s.toolButton} aria-label={tc.gifSearch}>
        <span className={s.gifGlyph} aria-hidden="true">
          GIF
        </span>
      </Button>
      <Popover placement="top start" offset={8} className={s.gifPopover}>
        <Dialog aria-label={tc.gifSearch} className={s.gifDialog}>
          {({ close }) => (
            <GifGrid
              onPick={(g) => {
                onPick(g);
                close();
              }}
            />
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
