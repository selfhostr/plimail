// The column of the Assistant of Courrier (dock.ts): one conversation per message open, kept while the tab lives,
// the open message read by the server with each request (`ai.chat` without a draft). An answer becomes a reply
// or a new message only on its button, and then only as the start of a draft in Écrire.
import { useEffect, useMemo, useRef } from 'react';
import { textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import s from './Ai.module.css';
import { type AnswerAction, ChatPanel } from './ChatPanel.tsx';
import { type DockMail, loadConversation, saveConversation, useAssistantDock } from './dock.ts';
import { ta } from './strings.ts';
import { useChat } from './useChat.ts';

const d = ta.dock;

export function AssistantDock() {
  const mail = useAssistantDock((x) => x.mail);
  const setOpen = useAssistantDock((x) => x.setOpen);
  // The field takes the caret when the column opens, not when the list moves to another message under it.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);
  const close = () => {
    setOpen(false);
    (
      document.querySelector<HTMLElement>('[data-assistant-toggle]') ?? document.getElementById('main')
    )?.focus();
  };
  // Another message, another conversation: the one about the message left is kept for when it comes back.
  return <DockChat key={mail?.id ?? ''} mail={mail} autoFocus={opening.current} onClose={close} />;
}

function DockChat({
  mail,
  autoFocus,
  onClose,
}: {
  mail: DockMail | null;
  autoFocus: boolean;
  onClose: () => void;
}) {
  const mailId = mail?.id ?? null;
  const memory = useMemo(
    () => ({
      load: () => loadConversation(mailId),
      save: (messages: Parameters<typeof saveConversation>[1]) => saveConversation(mailId, messages),
    }),
    [mailId],
  );
  const chat = useChat(
    () => ({ draft: null, replyTo: null, message: mailId ? { messageId: mailId } : null }),
    memory,
  );
  const start = (text: string) => ({ html: textToParagraphs(text), text });
  const actions: AnswerAction[] = mailId
    ? [
        {
          id: 'reply',
          label: d.reply,
          done: d.replied,
          run: (text) => openCompose({ mode: 'reply', messageId: mailId, prefill: start(text) }),
        },
      ]
    : [
        {
          id: 'new',
          label: d.newMail,
          done: d.newMailDone,
          run: (text) => openCompose({ mode: 'new', prefill: start(text) }),
        },
      ];

  return (
    <ChatPanel
      id="assistant-dock"
      className={s.dock}
      chat={chat}
      title={d.title}
      about={mail ? d.about(mail.subject?.trim() || d.noSubject) : undefined}
      intro={mail ? d.readContext : d.noMail}
      suggestions={mail ? d.readSuggestions : d.freeSuggestions}
      placeholder={d.placeholder}
      actions={actions}
      autoFocus={autoFocus}
      onClose={onClose}
    />
  );
}
