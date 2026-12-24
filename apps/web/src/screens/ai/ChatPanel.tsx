// The conversation with the assistant, beside a draft in Écrire or at the right of any other screen. Empty, it offers
// what can be done with what is open; then questions in bubbles, answers straight on the panel. An answer goes
// anywhere only on one of its buttons. Text is rendered as text, never as markup.

import { AI_FILES_MAX, type AiFoundMessage, type SseAsk } from '@plimail/contract';
import {
  IconButton,
  IconCalendar,
  IconChevronLeft,
  IconClose,
  IconPlus,
  IconSearch,
  Button as UiButton,
} from '@plimail/ui';
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button, Link } from 'react-aria-components';
import { locale } from '../../i18n/core.ts';
import { useCalendarView } from '../../settings/calendar/calendarPrefs.ts';
import { dayMonth, parseIsoDay, wall } from '../calendar/zone.ts';
import { IconPaperclip } from '../compose/icons.tsx';
import { attachmentUrl } from '../mail/attachmentFiles.ts';
import { shownSnippet } from '../mail/format.ts';
import s from './Ai.module.css';
import { aiBlocker } from './AiMenu.tsx';
import { IconAssistant } from './AssistantIcon.tsx';
import {
  AnswerReads,
  eventHref,
  eventTitle,
  mailHref,
  QuestionAbout,
  senderOf,
  subjectOf,
} from './about.tsx';
import type { ChatMessage } from './chat.ts';
import { type Cited, citationPieces, plainCitations } from './citations.ts';
import { addFiles, clearFiles, FileChips, fileOf, pastedFiles, removeFile, useGivenFiles } from './files.tsx';
import { History } from './History.tsx';
import { IconCheck, IconCopy, IconHistory, IconSend, IconStop } from './icons.tsx';
import { EventProposal, TasksProposal } from './Proposals.tsx';
import { useAiSettings } from './queries.ts';
import { RunFailure } from './ResultPanel.tsx';
import { AiRunError } from './run.ts';
import { ta } from './strings.ts';
import type { useChat } from './useChat.ts';

const c = ta.chat;

/** Failures the user fixes in Réglages › Assistant IA, not by asking again. */
const SETTINGS_CODES = new Set(['ai_disabled', 'ai_not_configured', 'ai_provider_error']);

/** What an answer can become, besides copied: put in the draft, or the start of a reply. The first is the main one. */
export type AnswerAction = {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Said once it is done. */
  done?: string;
  /** `files`: those of the question the user chose to join to the mail. */
  run: (text: string, files: File[]) => void;
  /** The answer becomes a mail, which the files of the question may join. */
  mail?: boolean;
};

/** One of the buttons of the empty conversation: it asks, or starts the question for the user to finish. */
export type Starter = { id: string; label: string; icon: ReactNode } & (
  | { ask: () => void }
  | { prefill: string }
);

type Applied = { index: number; how: string };

export function ChatPanel({
  id,
  chat,
  context,
  heading,
  starters,
  onAsk,
  actions,
  onClose,
  className,
  autoFocus = true,
  notice,
  onTop = false,
}: {
  id?: string;
  chat: ReturnType<typeof useChat>;
  /** What goes with the next question, shown in the box of the field (about.tsx); a removal gives the field back. */
  context: (toField: () => void) => ReactNode;
  /** Said over the buttons of the empty conversation. */
  heading: string;
  starters: readonly Starter[];
  /** Asks what the user wrote, about what `context` shows. `typed`: none of it was pasted or dropped. */
  onAsk: (content: string, typed: boolean) => void;
  /** The buttons under the answer to this question, before Copier. */
  actions: (question: ChatMessage) => readonly AnswerAction[];
  onClose: () => void;
  className?: string;
  /** The field takes the caret once the assistant can run. */
  autoFocus?: boolean;
  /** Said above the conversation for as long as it lasts, in place of where the text goes (search mode). */
  notice?: ReactNode;
  /** The details of an event are open: the panel stays within reach of them (dockEvent.ts). */
  onTop?: boolean;
}) {
  const settings = useAiSettings();
  const { state, stop, retry, reset } = chat;
  const [text, setText] = useState('');
  /** Part of the text in the field came from elsewhere. Unknown ways in count as such. */
  const brought = useRef(false);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [history, setHistory] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const headingId = useId();
  const blocked = aiBlocker(settings);
  const ready = !blocked;

  const focusFirst = useRef(autoFocus);
  useEffect(() => {
    if (ready && focusFirst.current) input.current?.focus();
  }, [ready]);
  // The newest words stay in view while the answer grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when the text changes.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.messages]);

  const toField = () => input.current?.focus();
  const files = useGivenFiles();
  const picker = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const [tooMany, setTooMany] = useState(false);
  const give = (list: File[]) => {
    if (list.length) setTooMany(!addFiles(list));
    toField();
  };
  // What is shown goes: a file still being read holds the question back.
  const reading = files.some((x) => !x.read && !x.failed);
  const submit = () => {
    if (state.running || reading || !text.trim()) return;
    setApplied(null);
    onAsk(text, !brought.current);
    brought.current = false;
    setText('');
  };
  const start = (x: Starter) => {
    setApplied(null);
    if ('ask' in x) x.ask();
    else {
      setText(x.prefill);
      toField();
    }
  };
  const settingsError =
    state.error instanceof AiRunError && SETTINGS_CODES.has(state.error.code) ? state.error.code : null;

  return (
    <section
      id={id}
      className={className ? `${s.chat} ${className}` : s.chat}
      aria-label={ta.dock.title}
      aria-busy={state.running}
      data-react-aria-top-layer={onTop || undefined}
      data-dropping={dropping || undefined}
      onDragOver={(e) => {
        if (blocked || history || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        if (!dropping) return;
        e.preventDefault();
        setDropping(false);
        give([...e.dataTransfer.files]);
      }}
      onKeyDown={(e) => {
        // Nothing typed here reaches the message's own shortcuts (Ctrl+Entrée sends it, Échap closes it).
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
        e.stopPropagation();
      }}
    >
      <div className={s.chatHead}>
        {history ? (
          <IconButton
            aria-label={c.history.back}
            icon={<IconChevronLeft />}
            onPress={() => {
              setHistory(false);
              toField();
            }}
          />
        ) : (
          <IconAssistant />
        )}
        <h2 className={s.chatTitle}>{history ? c.history.title : ta.dock.title}</h2>
        {blocked ? null : (
          <>
            {history ? null : (
              <IconButton
                aria-label={c.history.title}
                icon={<IconHistory />}
                onPress={() => setHistory(true)}
              />
            )}
            <IconButton
              aria-label={c.reset}
              icon={<IconPlus />}
              onPress={() => {
                setApplied(null);
                setHistory(false);
                clearFiles();
                setTooMany(false);
                reset();
                toField();
              }}
            />
          </>
        )}
        <IconButton aria-label={ta.panel.close} icon={<IconClose />} onPress={onClose} />
      </div>
      {blocked ? (
        <div className={s.chatOff}>{blocked}</div>
      ) : history ? (
        <History
          chat={chat}
          onDone={() => {
            setApplied(null);
            setHistory(false);
            toField();
          }}
        />
      ) : (
        <>
          {notice ? <p className={s.chatNotice}>{notice}</p> : null}
          <div className={s.chatLog} ref={log} role="log" aria-label={c.log} aria-live="polite">
            {state.messages.length === 0 ? (
              <div className={s.empty}>
                <h3 className={s.emptyTitle} id={headingId}>
                  {heading}
                </h3>
                <ul className={s.starters} aria-labelledby={headingId}>
                  {starters.map((x) => (
                    <li key={x.id}>
                      <Button className={s.starter} onPress={() => start(x)}>
                        {x.icon}
                        {x.label}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {state.messages.map((m, i) => {
              if (m.role === 'user') {
                return (
                  // The list only grows at its end: the position is the identity.
                  // biome-ignore lint/suspicious/noArrayIndexKey: append-only conversation.
                  <div key={i} className={s.question}>
                    <span className="sr-only">{c.you}</span>
                    <QuestionAbout question={m} />
                    <p className={s.bubble}>{m.content}</p>
                  </div>
                );
              }
              const question = state.messages.slice(0, i).findLast((x) => x.role === 'user');
              const last = i === state.messages.length - 1;
              const writing = last && state.running;
              const offered =
                m.content && !writing && !m.found && !m.tasks && m.proposed === undefined
                  ? { actions: question ? actions(question) : [] }
                  : null;
              const looked =
                m.searches?.length || m.reads?.length ? (
                  <>
                    {m.searches?.length ? (
                      <ul className={s.searches} aria-label={ta.search.searchesLabel}>
                        {m.searches.map((q, k) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: append-only, a query may come twice.
                          <li key={k}>{ta.search.searched(q)}</li>
                        ))}
                      </ul>
                    ) : null}
                    {m.reads?.length ? <AnswerReads reads={m.reads} /> : null}
                  </>
                ) : null;
              // A text that can leave as a mail says what it may hold where it is sent from, not far above.
              const besideButtons = looked !== null && offered?.actions.some((a) => a.mail) === true;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: append-only conversation.
                <div key={i} className={s.answer}>
                  <span className="sr-only">{c.ai}</span>
                  {besideButtons ? null : looked}
                  {m.tasks ? (
                    <TasksProposal
                      tasks={m.tasks}
                      messageId={question?.mail?.messageId ?? null}
                      settled={m.outcome}
                      onSettled={(outcome) => chat.settle(i, outcome)}
                    />
                  ) : m.content && !(question?.run && m.proposed !== undefined) ? (
                    <p className={s.answerText}>
                      <CitedText content={m.content} cited={m.cited} events={m.events} />
                    </p>
                  ) : writing ? (
                    <p role="status" className={s.chatHint}>
                      {waiting(m)}
                    </p>
                  ) : null}
                  {m.proposed !== undefined ? (
                    <EventProposal
                      event={m.proposed}
                      overlaps={m.overlaps ?? []}
                      settled={m.outcome !== undefined}
                      onSettled={() => chat.settle(i, { created: 1, failed: 0 })}
                    />
                  ) : null}
                  {m.found ? <FoundList found={m.found} /> : null}
                  {m.asks && last && !writing ? (
                    <OtherMails asks={m.asks} onAllow={chat.allowOtherMails} />
                  ) : null}
                  {besideButtons ? (
                    <>
                      <p className={s.chatHint}>{ta.about.mayHold}</p>
                      {looked}
                    </>
                  ) : null}
                  {offered ? (
                    <AnswerButtons
                      text={plainCitations(m.content)}
                      actions={offered.actions}
                      files={question?.files ?? []}
                      done={applied?.index === i ? applied.how : null}
                      onDone={(how) => setApplied({ index: i, how })}
                    />
                  ) : null}
                  {m.model && !writing ? <p className={s.model}>{ta.about.model(m.model)}</p> : null}
                </div>
              );
            })}
            {state.error ? (
              <div className={s.panelFoot}>
                <RunFailure error={state.error} onRetry={retry} />
                {settingsError ? (
                  <Link href="/settings/ai" className={s.link}>
                    {settingsError === 'ai_disabled' ? ta.enableIn : ta.openSettings}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
          {/* Not a form: Entrée here asks the assistant, it must never send the message. */}
          <div className={s.chatForm}>
            {context(toField)}
            <FileChips
              files={files}
              onRemove={(key) => {
                removeFile(key, state.messages);
                setTooMany(false);
                toField();
              }}
            />
            {tooMany ? (
              <p role="alert" className={s.chatHint}>
                {ta.files.tooMany(AI_FILES_MAX)}
              </p>
            ) : null}
            {dropping ? <p className={s.drop}>{ta.files.drop}</p> : null}
            <div className={s.chatField}>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                aria-hidden="true"
                tabIndex={-1}
                onChange={(e) => {
                  give([...(e.currentTarget.files ?? [])]);
                  e.currentTarget.value = '';
                }}
              />
              <IconButton
                className={s.chatAttach}
                aria-label={ta.files.add}
                icon={<IconPaperclip />}
                onPress={() => picker.current?.click()}
              />
              <textarea
                ref={input}
                className={s.chatInput}
                aria-label={c.inputLabel}
                placeholder={ta.dock.placeholder}
                rows={1}
                maxLength={4000}
                value={text}
                onChange={(e) => {
                  const how = (e.nativeEvent as InputEvent).inputType;
                  if (!e.target.value) brought.current = false;
                  else if (!how || /^(?:insertFrom|history)/.test(how)) brought.current = true;
                  setText(e.target.value);
                }}
                onPaste={(e) => {
                  const pasted = pastedFiles(e.clipboardData);
                  if (!pasted.length) return;
                  e.preventDefault();
                  give(pasted);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              {state.running ? (
                <IconButton className={s.chatSend} aria-label={c.stop} icon={<IconStop />} onPress={stop} />
              ) : (
                <IconButton
                  className={s.chatSend}
                  aria-label={c.send}
                  icon={<IconSend />}
                  onPress={submit}
                  isDisabled={reading || !text.trim()}
                />
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/** What is said until the first word: where the assistant is looking, once it looks. */
function waiting(m: ChatMessage): string {
  const read = m.reads?.at(-1);
  if (read?.attachment) return ta.about.readingFile;
  if (read?.inbox) return ta.about.readingInbox;
  if (read?.contact !== undefined) return ta.about.searchingContacts;
  if (read && !read.message) return ta.about.searchingCalendar;
  return m.searches?.length ? ta.search.searching : c.thinking;
}

/** The assistant wanted to look at other mails, with a stranger's text in front of it: the user says whether it may. */
function OtherMails({ asks, onAllow }: { asks: SseAsk; onAllow: () => void }) {
  const wanted = [
    ...asks.searches,
    ...(asks.inbox ? [asks.inbox === 'unread' ? ta.about.unread : ta.about.waiting] : []),
  ];
  return (
    <>
      <p className={s.chatHint}>{ta.otherMails.wants(wanted)}</p>
      <div className={s.turnActions}>
        <UiButton variant="secondary" icon={<IconSearch />} onPress={onAllow}>
          {ta.otherMails.allow}
        </UiButton>
      </div>
    </>
  );
}

/** Under an answer: the useful action first, as the main button, then the others, then copy as an icon. */
function AnswerButtons({
  text,
  actions,
  files,
  done,
  onDone,
}: {
  text: string;
  files: NonNullable<ChatMessage['files']>;
  actions: readonly AnswerAction[];
  done: string | null;
  onDone: (how: string) => void;
}) {
  // A file the mail was written from joins it only when asked. One of another day is no longer at hand.
  const [joined, setJoined] = useState<readonly string[]>([]);
  const offered = actions.some((a) => a.mail) ? files.filter((f) => fileOf(f.id)) : [];
  const copied = done === 'copied';
  const said = copied ? c.copied : actions.find((a) => a.id === done)?.done;
  return (
    <>
      {offered.map((f) => (
        <label key={f.id} className={s.check}>
          <input
            type="checkbox"
            checked={joined.includes(f.id)}
            onChange={(e) =>
              setJoined((j) => (e.target.checked ? [...j, f.id] : j.filter((id) => id !== f.id)))
            }
          />
          <span className={s.lineText}>{ta.files.attach(f.name)}</span>
        </label>
      ))}
      <div className={s.turnActions}>
        {actions.map((a, i) => (
          <UiButton
            key={a.id}
            variant={i === 0 ? 'primary' : 'secondary'}
            icon={a.icon}
            onPress={() => {
              a.run(
                text,
                joined.flatMap((id) => fileOf(id) ?? []),
              );
              onDone(a.id);
            }}
          >
            {a.label}
          </UiButton>
        ))}
        <IconButton
          aria-label={c.copy}
          icon={copied ? <IconCheck /> : <IconCopy />}
          onPress={() => {
            void navigator.clipboard?.writeText(text).then(() => onDone('copied'));
          }}
        />
      </div>
      {said ? (
        <p role="status" className={copied ? 'sr-only' : s.chatHint}>
          {said}
        </p>
      ) : null}
    </>
  );
}

const dateFormats = new Map<boolean, Intl.DateTimeFormat>();

function shortDate(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  let f = dateFormats.get(sameYear);
  if (!f) {
    f = new Intl.DateTimeFormat(locale(), {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
    dateFormats.set(sameYear, f);
  }
  return f.format(date);
}

/** An answer with its `[m1]` and `[e1]` marks as links to what it cites; a mark the server did not give is dropped. */
export function CitedText({ content, ...cited }: { content: string } & Cited) {
  const { zone } = useCalendarView();
  return citationPieces(content, cited).map((p, i) => {
    // biome-ignore-start lint/suspicious/noArrayIndexKey: pieces of one text, in order; one may be cited twice.
    if ('text' in p) return <span key={i}>{p.text}</span>;
    if ('event' in p) {
      const e = p.event;
      const day = e.allDay ? parseIsoDay(e.start) : wall(new Date(e.start), zone).day;
      return (
        <Link key={i} className={s.cite} href={eventHref(e, zone)}>
          <IconCalendar size="sm" />
          <span className={s.citeSubject}>{eventTitle(e)}</span>
          <span className={s.citeDate}>{day ? dayMonth(day) : ''}</span>
        </Link>
      );
    }
    const { cite } = p;
    return (
      <Fragment key={i}>
        <Link className={s.cite} href={mailHref(cite)}>
          <span className={s.citeFrom}>{senderOf(cite)}</span>
          <span className={s.citeSubject}>{subjectOf(cite)}</span>
          <span className={s.citeDate}>{shortDate(cite.date)}</span>
        </Link>
        {cite.files?.map((f) => (
          <Fragment key={f.part}>
            {' '}
            <Link className={s.cite} href={attachmentUrl(cite.id, f.part)} target="_blank">
              <IconPaperclip size="sm" />
              <span className={s.citeSubject}>{f.name}</span>
            </Link>
          </Fragment>
        ))}
      </Fragment>
    );
    // biome-ignore-end lint/suspicious/noArrayIndexKey: as above.
  });
}

/** The messages search mode found: each opens in its folder, as from the list. */
function FoundList({ found }: { found: readonly AiFoundMessage[] }) {
  if (found.length === 0) return <p className={s.chatHint}>{ta.search.none}</p>;
  return (
    <ul className={s.found} aria-label={ta.search.foundLabel(found.length)}>
      {found.map((m) => (
        <li key={m.id}>
          <Link className={s.foundItem} href={mailHref(m)} data-unread={m.isRead ? undefined : ''}>
            <span className={s.foundTop}>
              <span className={s.foundFrom}>{senderOf(m)}</span>
              <span className={s.foundDate}>{shortDate(m.date)}</span>
            </span>
            <span className={s.foundSubject}>
              {subjectOf(m)}
              {m.hasAttachments ? <span className="sr-only">{ta.search.attachment}</span> : null}
            </span>
            {m.snippet ? <span className={s.foundSnippet}>{shownSnippet(m.snippet)}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
