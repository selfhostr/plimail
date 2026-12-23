// The conversation with the assistant, beside a draft in Écrire or at the right of any other screen. Empty, it offers
// what can be done with what is open; then questions in bubbles, answers straight on the panel. An answer goes
// anywhere only on one of its buttons. Text is rendered as text, never as markup.

import type { AiFoundMessage } from '@plimail/contract';
import {
  IconButton,
  IconCalendar,
  IconChevronLeft,
  IconClose,
  IconPlus,
  Button as UiButton,
} from '@plimail/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button, Link } from 'react-aria-components';
import { locale } from '../../i18n/core.ts';
import { useCalendarView } from '../../settings/calendar/calendarPrefs.ts';
import { dayMonth, parseIsoDay, wall } from '../calendar/zone.ts';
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
  run: (text: string) => void;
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
  /** Asks what the user typed, about what `context` shows. */
  onAsk: (content: string) => void;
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
  const submit = () => {
    if (state.running || !text.trim()) return;
    setApplied(null);
    onAsk(text);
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
              const writing = i === state.messages.length - 1 && state.running;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: append-only conversation.
                <div key={i} className={s.answer}>
                  <span className="sr-only">{c.ai}</span>
                  {m.searches?.length ? (
                    <ul className={s.searches} aria-label={ta.search.searchesLabel}>
                      {m.searches.map((q, k) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: append-only, a query may come twice.
                        <li key={k}>{ta.search.searched(q)}</li>
                      ))}
                    </ul>
                  ) : null}
                  {m.reads?.length ? <AnswerReads reads={m.reads} /> : null}
                  {m.tasks ? (
                    <TasksProposal
                      tasks={m.tasks}
                      messageId={question?.mail?.messageId ?? null}
                      settled={m.outcome}
                      onSettled={(outcome) => chat.settle(i, outcome)}
                    />
                  ) : m.proposed !== undefined ? (
                    <EventProposal
                      event={m.proposed}
                      settled={m.outcome !== undefined}
                      onSettled={() => chat.settle(i, { created: 1, failed: 0 })}
                    />
                  ) : m.content ? (
                    <p className={s.answerText}>
                      <CitedText content={m.content} cited={m.cited} events={m.events} />
                    </p>
                  ) : writing ? (
                    <p role="status" className={s.chatHint}>
                      {waiting(m)}
                    </p>
                  ) : null}
                  {m.found ? <FoundList found={m.found} /> : null}
                  {m.content && !writing && !m.found && !m.tasks && m.proposed === undefined ? (
                    <AnswerButtons
                      text={plainCitations(m.content)}
                      actions={question ? actions(question) : []}
                      done={applied?.index === i ? applied.how : null}
                      onDone={(how) => setApplied({ index: i, how })}
                    />
                  ) : null}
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
            <div className={s.chatField}>
              <textarea
                ref={input}
                className={s.chatInput}
                aria-label={c.inputLabel}
                placeholder={ta.dock.placeholder}
                rows={1}
                maxLength={4000}
                value={text}
                onChange={(e) => setText(e.target.value)}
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
                  isDisabled={!text.trim()}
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
  if (read && !read.message) return ta.about.searchingCalendar;
  return m.searches?.length ? ta.search.searching : c.thinking;
}

/** Under an answer: the useful action first, as the main button, then the others, then copy as an icon. */
function AnswerButtons({
  text,
  actions,
  done,
  onDone,
}: {
  text: string;
  actions: readonly AnswerAction[];
  done: string | null;
  onDone: (how: string) => void;
}) {
  const copied = done === 'copied';
  const said = copied ? c.copied : actions.find((a) => a.id === done)?.done;
  return (
    <>
      <div className={s.turnActions}>
        {actions.map((a, i) => (
          <UiButton
            key={a.id}
            variant={i === 0 ? 'primary' : 'secondary'}
            icon={a.icon}
            onPress={() => {
              a.run(text);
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
    return (
      <Link key={i} className={s.cite} href={mailHref(p.cite)}>
        <span className={s.citeFrom}>{senderOf(p.cite)}</span>
        <span className={s.citeSubject}>{subjectOf(p.cite)}</span>
        <span className={s.citeDate}>{shortDate(p.cite.date)}</span>
      </Link>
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
            {m.snippet ? <span className={s.foundSnippet}>{m.snippet}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
