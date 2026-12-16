// The saved conversations of the user, in the place of the conversation (the bar above it is ChatPanel's): open one,
// delete one (confirmed in its row) or all of them (confirmed at the foot). Nothing here reaches the provider.
import { IconTrash } from '@plimail/ui';
import { useState } from 'react';
import { Button } from 'react-aria-components';
import { locale } from '../../i18n/core.ts';
import s from './Ai.module.css';
import { useConversations, useDeleteConversation, useDeleteConversations } from './queries.ts';
import { ta } from './strings.ts';
import type { useChat } from './useChat.ts';

const h = ta.chat.history;

export function History({
  chat,
  onDone,
}: {
  chat: Pick<ReturnType<typeof useChat>, 'open' | 'reset' | 'savedId'>;
  /** A conversation was opened: the conversation is shown again. */
  onDone: () => void;
}) {
  const list = useConversations();
  const remove = useDeleteConversation();
  const removeAll = useDeleteConversations();
  const [said, setSaid] = useState('');
  const [failed, setFailed] = useState(false);
  // The row asking "delete?", or the whole list.
  const [asking, setAsking] = useState<string | 'all' | null>(null);
  const items = list.data?.conversations ?? [];

  const open = (id: string) => {
    setFailed(false);
    chat.open(id).then(onDone, () => setFailed(true));
  };
  const forget = (id: string) => {
    setAsking(null);
    remove.mutate(id, {
      onSuccess: () => {
        // The open conversation is the one deleted: what is on screen goes with it.
        if (chat.savedId === id) chat.reset();
        setSaid(h.deleted);
      },
    });
  };
  const forgetAll = () => {
    setAsking(null);
    removeAll.mutate(undefined, {
      onSuccess: () => {
        chat.reset();
        setSaid(h.allDeleted);
      },
    });
  };

  return (
    <div className={s.history}>
      {list.isError || failed ? <p className={s.historyNote}>{h.failed}</p> : null}
      {list.isSuccess && items.length === 0 ? <p className={s.historyEmpty}>{h.empty}</p> : null}
      {items.length > 0 ? (
        <ul className={s.historyList} aria-label={h.title}>
          {items.map((c) => (
            <li key={c.id} className={s.historyItem} data-current={c.id === chat.savedId ? '' : undefined}>
              {asking === c.id ? (
                <div className={s.historyAsk}>
                  <span className={s.historyAskText}>{h.confirmOne}</span>
                  <Button autoFocus className={s.historyLink} onPress={() => setAsking(null)}>
                    {h.cancel}
                  </Button>
                  <Button className={s.historyDanger} onPress={() => forget(c.id)}>
                    {h.confirm}
                  </Button>
                </div>
              ) : (
                <>
                  <Button className={s.historyOpen} onPress={() => open(c.id)}>
                    <span className={s.historyName}>{c.title}</span>
                    <span className={s.historyDate}>{relativeDate(c.updatedAt)}</span>
                  </Button>
                  <Button
                    className={s.historyDelete}
                    aria-label={`${h.deleteOne} : ${c.title}`}
                    onPress={() => setAsking(c.id)}
                  >
                    <IconTrash size="sm" />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {items.length > 0 ? (
        <div className={s.historyFoot}>
          {asking === 'all' ? (
            <div className={s.historyAsk}>
              <span className={s.historyAskText}>{h.confirmAll}</span>
              <Button autoFocus className={s.historyLink} onPress={() => setAsking(null)}>
                {h.cancel}
              </Button>
              <Button className={s.historyDanger} onPress={forgetAll}>
                {h.confirm}
              </Button>
            </div>
          ) : (
            <Button className={s.historyLink} onPress={() => setAsking('all')}>
              {h.deleteAll}
            </Button>
          )}
        </div>
      ) : null}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

/** "Hier", "il y a 3 heures", else the day: a conversation is found by when it was left, not by a timestamp. */
export function relativeDate(iso: string, now: number = Date.now()): string {
  const at = new Date(iso).getTime();
  const diff = at - now;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const minutes = Math.round(diff / 60_000);
  if (minutes > -1) return rtf.format(0, 'minute');
  if (minutes > -60) return rtf.format(minutes, 'minute');
  const hours = Math.round(diff / 3_600_000);
  if (hours > -24) return rtf.format(hours, 'hour');
  const days = Math.round(diff / 86_400_000);
  if (days > -7) return rtf.format(days, 'day');
  return new Intl.DateTimeFormat(locale(), {
    day: 'numeric',
    month: 'short',
    ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
  }).format(new Date(at));
}
