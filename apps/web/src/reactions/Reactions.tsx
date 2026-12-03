// Emoji reactions in the reading pane: the button of the mockup's sender row opens a small picker (ten
// frequent emoji, and a search); the reactions received show under the mail as chips.
import { IconButton, IconSearch } from '@plimail/ui';
import { useState } from 'react';
import {
  Autocomplete,
  Dialog,
  DialogTrigger,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
  SearchField,
} from 'react-aria-components';
import { useAnnounce } from '../a11y/announce.ts';
import { IconReact } from '../screens/mail/icons.tsx';
import { t } from '../strings.ts';
import { searchEmoji } from './emoji.ts';
import { groupReactions, type useReactions } from './queries.ts';
import s from './Reactions.module.css';

type State = ReturnType<typeof useReactions>;

export function ReactionPicker({ send }: { send: State['send'] }) {
  return (
    <DialogTrigger>
      <IconButton
        className={s.trigger}
        aria-label={t.reactions.pick}
        icon={<IconReact />}
        isDisabled={send.isPending}
      />
      <Popover placement="bottom end" className={s.popover}>
        <Dialog aria-label={t.reactions.pick} className={s.dialog}>
          {({ close }) => (
            <Picker
              onPick={(emoji) => {
                close();
                send.mutate(emoji);
              }}
            />
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function Picker({ onPick }: { onPick: (emoji: string) => void }) {
  const [input, setInput] = useState('');
  const shown = searchEmoji(input);
  const typed = input.trim().length > 0;
  return (
    <Autocomplete inputValue={input} onInputChange={setInput}>
      <SearchField autoFocus aria-label={t.reactions.search} className={s.field}>
        <IconSearch />
        <Input className={s.input} placeholder={t.reactions.search} />
      </SearchField>
      <p className={s.heading}>{typed ? t.reactions.results : t.reactions.frequent}</p>
      <ListBox
        aria-label={typed ? t.reactions.results : t.reactions.frequent}
        layout="grid"
        className={s.grid}
        onAction={(key) => onPick(String(key))}
        renderEmptyState={() => <p className={s.none}>{t.reactions.none}</p>}
      >
        {shown.map((e) => (
          <ListBoxItem key={e.char} id={e.char} textValue={`${e.char} ${e.words}`} className={s.emoji}>
            {e.char}
          </ListBoxItem>
        ))}
      </ListBox>
    </Autocomplete>
  );
}

/** The chips under the mail, and what happened to the reaction just sent. Nothing when there is nothing to say. */
export function ReactionList({ state, own }: { state: State; own: ReadonlySet<string> }) {
  const groups = groupReactions(state.list.data?.reactions ?? [], own);
  const { notice } = state;
  // Inserted with its text, a status is often not read out: the page's live region says it.
  useAnnounce(notice && notice.kind !== 'error' ? notice.text : null);
  if (groups.length === 0 && !notice && !state.list.isError) return null;
  return (
    <div className={s.bar}>
      {groups.length > 0 && (
        <ul className={s.chips} aria-label={t.reactions.list}>
          {groups.map((g) => (
            <li
              key={g.emoji}
              className={s.chip}
              data-own={g.ownAddress || undefined}
              title={g.names.join(', ')}
              aria-label={`${g.emoji} ${g.names.join(', ')}`}
            >
              <span aria-hidden="true">{g.emoji}</span>
              <span aria-hidden="true" className={s.count}>
                {g.names.length}
              </span>
            </li>
          ))}
        </ul>
      )}
      {state.list.isError && !groups.length ? (
        <p role="status" className={s.note}>
          {t.reactions.loadError}
        </p>
      ) : null}
      {notice && (
        <p
          role={notice.kind === 'error' ? 'alert' : undefined}
          className={notice.kind === 'error' ? s.error : s.note}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
