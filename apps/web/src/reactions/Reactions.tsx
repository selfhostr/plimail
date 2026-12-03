// Emoji reactions in the reading pane: the button of the mockup's sender row opens the emoji picker (the same
// as the composer's, loaded on first use); the reactions received show under the mail as chips.
import { IconButton } from '@plimail/ui';
import { lazy, Suspense } from 'react';
import { Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { useAnnounce } from '../a11y/announce.ts';
import { IconReact } from '../screens/mail/icons.tsx';
import { t } from '../strings.ts';
import { groupReactions, type useReactions } from './queries.ts';
import s from './Reactions.module.css';

const EmojiPicker = lazy(() => import('../emoji/EmojiPicker.tsx'));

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
            <Suspense fallback={<p className={s.none}>{t.loading}</p>}>
              <EmojiPicker
                onPick={(emoji) => {
                  close();
                  send.mutate(emoji);
                }}
              />
            </Suspense>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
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
