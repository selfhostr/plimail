// The saved conversations of the user, in the place of the conversation: open one, start a new one, delete one
// or all of them. Nothing here reaches the assistant's provider.
import { IconTrash, Button as UiButton } from '@plimail/ui';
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
  /** The conversation is shown again (one was opened, or a new one started). */
  onDone: () => void;
}) {
  const list = useConversations();
  const remove = useDeleteConversation();
  const removeAll = useDeleteConversations();
  const [said, setSaid] = useState('');
  const [failed, setFailed] = useState(false);
  const items = list.data?.conversations ?? [];

  const open = (id: string) => {
    setFailed(false);
    chat.open(id).then(onDone, () => setFailed(true));
  };
  const forget = (id: string) => {
    remove.mutate(id, {
      onSuccess: () => {
        // The open conversation is the one deleted: what is on screen goes with it.
        if (chat.savedId === id) chat.reset();
        setSaid(h.deleted);
      },
    });
  };

  return (
    <div className={s.history}>
      <div className={s.historyBar}>
        <UiButton
          variant="primary"
          onPress={() => {
            chat.reset();
            onDone();
          }}
        >
          {ta.chat.reset}
        </UiButton>
        <UiButton onPress={onDone}>{h.back}</UiButton>
      </div>
      <h4 className={s.historyTitle}>{h.title}</h4>
      {list.isError || failed ? <p className={s.chatHint}>{h.failed}</p> : null}
      {list.isSuccess && items.length === 0 ? <p className={s.chatHint}>{h.empty}</p> : null}
      {items.length > 0 ? (
        <ul className={s.historyList} aria-label={h.title}>
          {items.map((c) => (
            <li key={c.id} className={s.historyItem} data-current={c.id === chat.savedId ? '' : undefined}>
              <Button className={s.historyOpen} onPress={() => open(c.id)}>
                <span className={s.historyName}>{c.title}</span>
                <span className={s.historyDate}>{shortDate(c.updatedAt)}</span>
              </Button>
              <Button
                className={s.historyDelete}
                aria-label={`${h.deleteOne} : ${c.title}`}
                onPress={() => forget(c.id)}
              >
                <IconTrash size="sm" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {items.length > 0 ? (
        <div className={s.historyBar}>
          <UiButton
            onPress={() =>
              removeAll.mutate(undefined, {
                onSuccess: () => {
                  chat.reset();
                  setSaid(h.allDeleted);
                },
              })
            }
          >
            {h.deleteAll}
          </UiButton>
        </div>
      ) : null}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

const shortDate = (iso: string) =>
  new Intl.DateTimeFormat(locale(), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
