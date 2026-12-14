// The Assistant column (dock.ts), the one conversation panel of the app, in its three modes:
// - `read`: one conversation per message open, kept while the tab lives, the open message read by the server
//   with each request (`ai.chat` without a draft). An answer becomes a reply or a new message only on its button.
// - `compose`: the draft of Écrire, read with each request; an answer goes into it only on Remplacer or Insérer.
// - `search`: "Chercher dans mes mails" (`ai.chat` with `context.search`), the messages found listed as links.
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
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
import { providerOf, useAiSettings } from './queries.ts';
import { ta } from './strings.ts';
import { dockBox, sameBox } from './place.ts';
import { useChat } from './useChat.ts';

/** The conversation of search mode, and that of a compose session, kept beside the ones per message. */
const SEARCH_CONVERSATION = '\u0001search';
const composeConversation = (key: string) => `\u0001compose:${key}`;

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
  // Another message, another conversation: the one about the message left is kept for when it comes back.
  if (mode === 'search') return <SearchChat key="search" autoFocus={opening.current} onClose={close} />;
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

function useKeptChat(key: string | null, context: () => ChatContext) {
  const memory = useMemo(
    () => ({
      load: () => loadConversation(key),
      save: (messages: Parameters<typeof saveConversation>[1]) => saveConversation(key, messages),
      loadId: () => loadConversationId(key),
      saveId: (id: string | null) => saveConversationId(key, id),
    }),
    [key],
  );
  return useChat(context, memory);
}

function ReadChat({ mail, autoFocus, onClose }: Common & { mail: DockMail | null }) {
  const mailId = mail?.id ?? null;
  const chat = useKeptChat(mailId, () => ({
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
  const chat = useKeptChat(composeConversation(compose.key), () => compose.chatContext());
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

function SearchChat({ autoFocus, onClose }: Common) {
  const settings = useAiSettings();
  const chat = useKeptChat(SEARCH_CONVERSATION, () => ({ draft: null, replyTo: null, search: true }));
  const provider = providerOf(settings.data);
  const q = ta.search;
  return (
    <ChatPanel
      id="assistant-dock"
      className={s.dock}
      chat={chat}
      title={d.title}
      about={q.title}
      intro={q.intro}
      notice={provider ? (provider.local ? q.noticeLocal : q.notice)(provider.label) : undefined}
      suggestions={q.suggestions}
      placeholder={q.placeholder}
      actions={[]}
      autoFocus={autoFocus}
      onClose={onClose}
    />
  );
}
