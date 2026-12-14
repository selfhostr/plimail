// The Assistant column (dock.ts), the one conversation panel of the app, in its two modes (one history for both):
// - `read`: one conversation per message open, kept while the tab lives, the open message read by the server
//   with each request (`ai.chat` without a draft). An answer becomes a reply or a new message only on its button.
// - `compose`: the draft of Écrire, read with each request; an answer goes into it only on Remplacer or Insérer.
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import s from './Ai.module.css';
import { type AnswerAction, ChatPanel } from './ChatPanel.tsx';
import type { ChatContext } from './chat.ts';
import {
  closeDock,
  type DockCompose,
  type DockMail,
  loadConversation,
  loadConversationId,
  saveConversation,
  saveConversationId,
  useAssistantDock,
} from './dock.ts';
import { ta } from './strings.ts';
import { dockBox, sameBox } from './place.ts';
import { useChat } from './useChat.ts';

const d = ta.dock;

export function AssistantDock() {
  const mode = useAssistantDock((x) => x.mode);
  const mail = useAssistantDock((x) => x.mail);
  const compose = useAssistantDock((x) => x.compose);
  // The field takes the caret when the column opens or changes mode, not when the list moves to another message.
  const opening = useRef(true);
  const shownMode = useRef(mode);
  if (shownMode.current !== mode) {
    shownMode.current = mode;
    opening.current = true;
  }
  useEffect(() => {
    opening.current = false;
  });
  const close = closeDock;
  if (mode === 'compose' && compose) {
    return (
      <ComposeChat
        key={`compose:${compose.key}`}
        compose={compose}
        autoFocus={opening.current}
        onClose={close}
      />
    );
  }
  return <ReadChat key={mail?.id ?? ''} mail={mail} autoFocus={opening.current} onClose={close} />;
}

type Common = { autoFocus: boolean; onClose: () => void };

/** The one conversation, shared by every context (dock.ts). */
const memory = {
  load: loadConversation,
  save: saveConversation,
  loadId: loadConversationId,
  saveId: saveConversationId,
};

function useKeptChat(context: () => ChatContext) {
  return useChat(context, memory);
}

function ReadChat({ mail, autoFocus, onClose }: Common & { mail: DockMail | null }) {
  const mailId = mail?.id ?? null;
  const chat = useKeptChat(() => ({
    draft: null,
    replyTo: null,
    message: mailId ? { messageId: mailId } : null,
  }));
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

function ComposeChat({ compose, autoFocus, onClose }: Common & { compose: DockCompose }) {
  // The draft is read when a message goes, not when the column opened: it is what the user has written since.
  const chat = useKeptChat(() => compose.chatContext());
  const box = useDockedBox(compose);
  const panel = (
    <ChatPanel
      id="assistant-dock"
      className={box ? s.dockAttached : s.dock}
      chat={chat}
      title={d.title}
      about={d.composeAbout(compose.subject().trim() || d.noSubject)}
      intro={ta.chat.context}
      suggestions={ta.chat.suggestions}
      placeholder={ta.chat.placeholder}
      actions={[
        { id: 'replace', label: ta.chat.replace, done: ta.chat.replaced, run: compose.replace },
        { id: 'insert', label: ta.chat.insert, done: ta.chat.inserted, run: compose.insert },
      ]}
      autoFocus={autoFocus}
      onClose={onClose}
    />
  );
  if (!box) return panel;
  // Docked against the window of Écrire: right of it, else left of it, else over its right side.
  const style: CSSProperties = {
    position: 'fixed',
    zIndex: 31,
    top: box.top,
    left: box.left,
    width: box.width,
    height: box.height,
    visibility: box.hidden ? 'hidden' : 'visible',
  };
  return (
    <div data-dock-attached={box.side} style={style}>
      {panel}
    </div>
  );
}

/** Where the column sits against the window of Écrire it talks about, followed while the window moves or resizes. */
function useDockedBox(compose: DockCompose) {
  const measure = () => {
    const rect = compose.anchor()?.getBoundingClientRect();
    // No window, or one with no layout (not drawn): the column keeps its place at the right of the page.
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return dockBox(rect, window.innerWidth, window.innerHeight);
  };
  const [box, setBox] = useState(measure);
  const latest = useRef(measure);
  latest.current = measure;
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const next = latest.current();
      setBox((prev) => (sameBox(prev, next) ? prev : next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return box;
}
