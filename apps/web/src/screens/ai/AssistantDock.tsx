// The Assistant column (dock.ts), the one conversation panel of the app, in its two modes (one history for both):
// - `read`: about the mail or the event open, which the server reads with each question (`ai.chat` without a draft)
//   for as long as its card is above the field. An answer becomes a reply or a new message only on its button.
// - `compose`: the draft of Écrire, read with each request; an answer goes into it only on Remplacer or Insérer.

import type { AiFoundMessage, AiRunInput, ReadAction } from '@plimail/contract';
import { IconCalendar, IconCompose, IconMail } from '@plimail/ui';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { useAccounts, useCalendars } from '../../app/api.ts';
import { uuid } from '../../app/uuid.ts';
import { useCalendarView } from '../../settings/calendar/calendarPrefs.ts';
import { browserZone } from '../calendar/zone.ts';
import type { Attachment, Recipient } from '../compose/draft.ts';
import { base64Of, readDataUrl, safeFilename } from '../compose/files.ts';
import { textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import { useMessage } from '../mail/queries.ts';
import s from './Ai.module.css';
import { ContextCard, DraftCard, EventCard, MailCard } from './about.tsx';
import { type AnswerAction, ChatPanel, type Starter } from './ChatPanel.tsx';
import type { ChatMessage } from './chat.ts';
import {
  loadConversation,
  loadConversationId,
  saveConversation,
  saveConversationId,
} from './conversation.ts';
import { closeDock, type DockCompose, type DockEvent, type DockMail, useAssistantDock } from './dock.ts';
import { filesToSend } from './files.tsx';
import { IconCheck, IconChecklist, IconReply, IconSummary, IconTranslate } from './icons.tsx';
import { asksForOtherMails } from './ownRequest.ts';
import { dockBox, sameBox } from './place.ts';
import { useAiSettings } from './queries.ts';
import { languageLabel, ta } from './strings.ts';
import { useChat } from './useChat.ts';

const st = ta.start;
const d = ta.dock;

export function AssistantDock() {
  const mode = useAssistantDock((x) => x.mode);
  const compose = useAssistantDock((x) => x.compose);
  // The field takes the caret when the column opens or changes mode, not when another message or event opens.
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
  return <ReadChat autoFocus={opening.current} onClose={close} />;
}

type Common = { autoFocus: boolean; onClose: () => void };

/** The one conversation, shared by every context (conversation.ts). */
const memory = {
  load: loadConversation,
  save: saveConversation,
  loadId: loadConversationId,
  saveId: saveConversationId,
};

const start = (text: string) => ({ html: textToParagraphs(text), text });

/** The files as Écrire carries them. One that cannot be read any more is left out, and missing from the window. */
async function attachmentsOf(files: readonly File[]): Promise<{ attachments?: Attachment[] }> {
  const read = await Promise.allSettled(
    files.map(async (f) => ({
      id: uuid(),
      filename: safeFilename(f.name),
      contentType: f.type || 'application/octet-stream',
      size: f.size,
      content: base64Of(await readDataUrl(f, () => {})),
    })),
  );
  const attachments = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  return attachments.length ? { attachments } : {};
}

/** Opens Écrire, with the files once they are read. */
function openWith(files: readonly File[], open: (extra: { attachments?: Attachment[] }) => void): void {
  if (!files.length) open({});
  else void attachmentsOf(files).then(open);
}

/** "Nouveau mail avec ce texte", to the guests when the answer was about an event. */
const newMail = (extra: { to?: Recipient[]; subject?: string } = {}): AnswerAction => ({
  id: 'new',
  label: d.newMail,
  icon: <IconCompose />,
  done: d.newMailDone,
  mail: true,
  run: (text, files) =>
    openWith(files, (joined) =>
      openCompose({ mode: 'new', prefill: { ...start(text), ...extra, ...joined } }),
    ),
});

/** Questions whose answer is read, not sent to anybody. */
const READ_ONLY = new Set(['prepare', 'related', 'waiting', 'unread', 'week']);

function ReadChat({ autoFocus, onClose }: Common) {
  const removed = useAssistantDock((x) => x.removed);
  const openMail = useAssistantDock((x) => x.mail);
  const openEvent = useAssistantDock((x) => x.event);
  // What is open goes with each question, as the card says; its cross asks without it, until another one opens.
  const event = openEvent && openEvent.id !== removed ? openEvent : null;
  const mail = !openEvent && openMail && openMail.id !== removed ? openMail : null;
  const { zone } = useCalendarView();
  const settings = useAiSettings();
  const calendars = useCalendars();
  const accounts = useAccounts();
  // From the question, not from what is open now: what is written above it is what goes.
  const chat = useChat(
    (q) => ({
      draft: null,
      replyTo: null,
      message: q.mail ? { messageId: q.mail.id } : null,
      ...(q.event ? { event: { eventId: q.event.eventId, recurrenceId: q.event.recurrenceId } } : {}),
      ...(q.files ? { files: q.files.map((f) => f.id) } : {}),
      ...(q.otherMails ? { otherMails: true } : {}),
      calendar: true,
      timeZone: zone,
    }),
    memory,
  );
  // The details of an event keep clear of the panel: they are placed again once it is there.
  const placed = useRef(false);
  useEffect(() => {
    if (openEvent && !placed.current) window.dispatchEvent(new Event('resize'));
    placed.current = true;
  }, [openEvent]);
  const about = { ...(mail ? { mail } : {}), ...(event ? { event } : {}) };
  const ask = (content: string, kind?: string, typed = false) =>
    chat.send({
      content,
      ...about,
      ...filesToSend(),
      ...(kind ? { kind } : {}),
      // These two are for the mails about the event: that is what was pressed. Or it is what was typed.
      ...(kind === 'prepare' || kind === 'related' || asksForOtherMails(content, { typed, mailOpen: !!mail })
        ? { otherMails: true }
        : {}),
    });

  const mine = new Set((accounts.data ?? []).map((x) => x.email_address?.toLowerCase()));
  const guestsOf = (e: ChatMessage['event']) =>
    ((e as DockEvent | undefined)?.guests ?? []).filter((g) => !mine.has(g.email.toLowerCase()));

  /** An action of its own on a mail (`ai.run`): its result comes with its real buttons. */
  const run = (action: ReadAction, on: DockMail, content: string, options?: AiRunInput['options']) =>
    chat.send({ content, mail: on, kind: action, run: { action, messageId: on.id, options } });
  const findEvent = (on: DockMail) => run('event', on, st.event.ask, { timeZone: browserZone() });

  const asks = (
    id: 'prepare' | 'related' | 'guests' | 'waiting' | 'unread' | 'week',
    icon: ReactNode,
  ): Starter => ({
    id,
    icon,
    label: st[id].label,
    ask: () => ask(st[id].ask, id),
  });
  const language = settings.data?.translateTo ?? 'fr';
  const starters: Starter[] = mail
    ? [
        {
          id: 'summarize',
          icon: <IconSummary />,
          label: st.summarize.label,
          ask: () => run('summarize', mail, st.summarize.ask),
        },
        {
          id: 'reply',
          icon: <IconReply />,
          label: st.reply.label,
          ask: () => run('reply', mail, st.reply.ask),
        },
        {
          id: 'tasks',
          icon: <IconChecklist />,
          label: st.tasks.label,
          ask: () => run('tasks', mail, st.tasks.ask, { timeZone: browserZone() }),
        },
        { id: 'event', icon: <IconCalendar />, label: st.event.label, ask: () => findEvent(mail) },
        {
          id: 'translate',
          icon: <IconTranslate />,
          label: st.translate.label,
          ask: () => run('translate', mail, st.translate.ask(languageLabel(language)), { language }),
        },
      ]
    : event
      ? [
          asks('prepare', <IconChecklist />),
          asks('related', <IconMail />),
          ...(guestsOf(event).length > 0 ? [asks('guests', <IconCompose />)] : []),
        ]
      : [
          asks('waiting', <IconReply />),
          asks('unread', <IconSummary />),
          ...(calendars.data?.length ? [asks('week', <IconCalendar />)] : []),
          { id: 'write', icon: <IconCompose />, label: st.write.label, prefill: st.write.ask },
        ];

  const actions = (q: ChatMessage): AnswerAction[] => {
    if (q.kind && READ_ONLY.has(q.kind)) return [];
    if (q.mail) {
      const on = q.mail;
      const reply = (label: string, withText: boolean): AnswerAction => ({
        id: 'reply',
        label,
        icon: <IconReply />,
        done: d.replied,
        mail: withText,
        run: (text, files) =>
          openWith(files, (joined) =>
            openCompose({
              mode: 'reply',
              messageId: on.id,
              ...(withText ? { prefill: { ...start(text), ...joined } } : {}),
            }),
          ),
      });
      if (q.kind === 'translate') return [reply(d.answer, false)];
      if (q.kind === 'summarize') {
        return [
          reply(d.answer, false),
          { id: 'event', label: st.event.label, icon: <IconCalendar />, run: () => findEvent(on) },
        ];
      }
      return [reply(d.reply, true)];
    }
    if (!q.event) return [newMail()];
    return [newMail({ to: guestsOf(q.event), subject: q.event.summary })];
  };

  return (
    <ChatPanel
      id="assistant-dock"
      className={s.dock}
      onTop={!!openEvent}
      chat={chat}
      context={(toField) => {
        const remove = (id: string) => () => {
          useAssistantDock.setState({ removed: id });
          toField();
        };
        if (event) return <EventCard event={event} onRemove={remove(event.id)} />;
        return mail ? <MailCard mail={mail} thread={mail.thread ?? null} onRemove={remove(mail.id)} /> : null;
      }}
      heading={st.titles[mail ? 'mail' : event ? 'event' : 'nothing']}
      starters={starters}
      onAsk={(content, typed) => ask(content, undefined, typed)}
      actions={actions}
      autoFocus={autoFocus}
      onClose={onClose}
    />
  );
}

/** The windows of Écrire whose answered mail was taken out of the context, for as long as the tab lives. */
const withoutReply = new Set<string>();

function ComposeChat({ compose, autoFocus, onClose }: Common & { compose: DockCompose }) {
  const [without, setWithout] = useState(() => withoutReply.has(compose.key));
  const answeredId = without ? undefined : compose.chatContext().replyTo?.messageId;
  const detail = useMessage(answeredId).data;
  const answered: AiFoundMessage | null =
    answeredId && detail
      ? {
          id: detail.id,
          accountId: detail.account_id,
          folder: detail.folder,
          subject: detail.subject,
          fromName: detail.from_name,
          fromEmail: detail.from_email,
          date: detail.date,
          snippet: detail.snippet,
          isRead: detail.is_read,
          hasAttachments: detail.has_attachments,
        }
      : null;
  // The draft is read when a message goes, not when the column opened: it is what the user has written since.
  const chat = useChat((q) => {
    const now = compose.chatContext();
    return {
      ...now,
      ...(q.answered ? {} : { replyTo: null }),
      ...(q.files ? { files: q.files.map((f) => f.id) } : {}),
    };
  }, memory);
  const subject = () => compose.subject().trim() || d.noSubject;
  const ask = (content: string) =>
    chat.send({
      content,
      draft: subject(),
      ...filesToSend(),
      ...(answeredId ? { answered: true } : {}),
      ...(answered ? { mail: answered } : {}),
    });
  const put = (write: (text: string) => void) => (text: string, files: File[]) => {
    write(text);
    if (files.length) compose.attach(files);
  };
  const box = useDockedBox(compose);
  const panel = (
    <ChatPanel
      id="assistant-dock"
      className={box ? s.dockAttached : s.dock}
      chat={chat}
      context={(toField) => {
        const remove = () => {
          withoutReply.add(compose.key);
          setWithout(true);
          toField();
        };
        return (
          <>
            <DraftCard subject={subject()} />
            {answered ? (
              <MailCard mail={answered} thread={detail?.thread_id ?? null} onRemove={remove} />
            ) : answeredId ? (
              <ContextCard icon={<IconMail />} title={ta.about.answered} onRemove={remove} />
            ) : null}
          </>
        );
      }}
      heading={st.titles.draft}
      starters={[
        { id: 'fix', icon: <IconCheck />, label: st.fix.label, ask: () => ask(st.fix.ask) },
        { id: 'shorten', icon: <IconSummary />, label: st.shorten.label, ask: () => ask(st.shorten.ask) },
        { id: 'tone', icon: <IconCompose />, label: st.tone.label, ask: () => ask(st.tone.ask) },
      ]}
      onAsk={(content) => ask(content)}
      actions={() => [
        {
          id: 'replace',
          label: ta.chat.replace,
          done: ta.chat.replaced,
          mail: true,
          run: put(compose.replace),
        },
        { id: 'insert', label: ta.chat.insert, done: ta.chat.inserted, mail: true, run: put(compose.insert) },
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
