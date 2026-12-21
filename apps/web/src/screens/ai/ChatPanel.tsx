// A conversation with the assistant: beside the draft in Écrire (it sees the draft and the message answered),
// and beside the reading pane in Courrier (it sees the message open). An answer goes anywhere only on one of
// its buttons. Text is rendered as text, never as markup.

import type { AiFoundMessage } from '@plimail/contract';
import {
  IconButton,
  IconChevronLeft,
  IconClose,
  IconCompose,
  IconMail,
  IconPlus,
  Button as UiButton,
} from '@plimail/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button, Link } from 'react-aria-components';
import { locale } from '../../i18n/core.ts';
import { folderHref } from '../../shell/MailNav.tsx';
import s from './Ai.module.css';
import { aiBlocker } from './AiMenu.tsx';
import { citationPieces, plainCitations } from './citations.ts';
import { History } from './History.tsx';
import { IconHistory, IconSend, IconSparkle, IconStop } from './icons.tsx';
import { useAiSettings } from './queries.ts';
import { RunFailure } from './ResultPanel.tsx';
import { AiRunError } from './run.ts';
import { ta } from './strings.ts';
import type { useChat } from './useChat.ts';

const c = ta.chat;

/** Failures the user fixes in Réglages › Assistant IA, not by asking again. */
const SETTINGS_CODES = new Set(['ai_disabled', 'ai_not_configured', 'ai_provider_error']);

/** What an answer can become, besides copied: put in the draft, or the start of a reply. */
export type AnswerAction = {
  id: string;
  label: string;
  /** Said once it is done. */
  done: string;
  run: (text: string) => void;
};

/** What goes with the next question, drawn as a joined file: the open mail, or the draft of Écrire (no `mail`). */
export type Joined = { mail?: AiFoundMessage; title: string; onRemove?: () => void };

type Applied = { index: number; how: string };

export function ChatPanel({
  id,
  chat,
  title = c.title,
  joined,
  starters = [],
  placeholder = c.placeholder,
  actions,
  onClose,
  className,
  autoFocus = true,
  notice,
}: {
  id?: string;
  chat: ReturnType<typeof useChat>;
  title?: string;
  joined?: Joined | undefined;
  /** Questions offered while the conversation is empty; a press asks one. */
  starters?: readonly string[];
  placeholder?: string;
  /** The buttons under an answer, before Copier. */
  actions: readonly AnswerAction[];
  onClose: () => void;
  className?: string;
  /** The field takes the caret once the assistant can run. */
  autoFocus?: boolean;
  /** Said above the conversation for as long as it lasts, in place of where the text goes (search mode). */
  notice?: ReactNode;
}) {
  const settings = useAiSettings();
  const { state, send, stop, retry, reset } = chat;
  const [text, setText] = useState('');
  const [applied, setApplied] = useState<Applied | null>(null);
  const [history, setHistory] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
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

  const ask = (q: string) => {
    if (state.running || !q.trim()) return;
    setApplied(null);
    send(q, joined?.mail);
  };
  const submit = () => {
    if (state.running || !text.trim()) return;
    ask(text);
    setText('');
  };
  const settingsError =
    state.error instanceof AiRunError && SETTINGS_CODES.has(state.error.code) ? state.error.code : null;

  return (
    <section
      id={id}
      className={className ? `${s.chat} ${className}` : s.chat}
      aria-label={title}
      aria-busy={state.running}
      onKeyDown={(e) => {
        // Nothing typed here reaches the message's own shortcuts (Ctrl+Entrée sends it, Échap closes it).
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
        e.stopPropagation();
      }}
    >
      <div className={s.panelHead}>
        {history ? (
          <IconButton
            size="sm"
            aria-label={c.history.back}
            icon={<IconChevronLeft size="sm" />}
            onPress={() => {
              setHistory(false);
              input.current?.focus();
            }}
          />
        ) : (
          <span className={s.panelIcon}>
            <IconSparkle size="sm" />
          </span>
        )}
        <h3 className={s.panelTitle}>{history ? c.history.title : title}</h3>
        {!blocked && !history ? (
          <IconButton
            size="sm"
            aria-label={c.history.open}
            icon={<IconHistory size="sm" />}
            onPress={() => setHistory(true)}
          />
        ) : null}
        {(state.messages.length > 0 || history) && !blocked ? (
          <IconButton
            size="sm"
            aria-label={c.reset}
            icon={<IconPlus size="sm" />}
            onPress={() => {
              setApplied(null);
              setHistory(false);
              reset();
              input.current?.focus();
            }}
          />
        ) : null}
        <IconButton size="sm" aria-label={ta.panel.close} icon={<IconClose size="sm" />} onPress={onClose} />
      </div>
      {blocked ? (
        <div className={s.chatOff}>{blocked}</div>
      ) : history ? (
        <History
          chat={chat}
          onDone={() => {
            setApplied(null);
            setHistory(false);
            input.current?.focus();
          }}
        />
      ) : (
        <>
          {notice ? <p className={s.chatNotice}>{notice}</p> : null}
          <div className={s.chatLog} ref={log} role="log" aria-label={c.log} aria-live="polite">
            {state.messages.length === 0 && starters.length > 0 ? (
              <ul className={s.starters} aria-label={c.starters}>
                {starters.map((q) => (
                  <li key={q}>
                    <Button className={s.starter} onPress={() => ask(q)}>
                      {q}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {state.messages.map((m, i) => {
              // Its tile stands on the first question about a mail, not again on those that follow.
              const before = state.messages.slice(0, i).findLast((x) => x.role === 'user')?.mail?.id;
              const last = i === state.messages.length - 1;
              const writing = last && state.running && m.role === 'assistant';
              const done = applied?.index === i ? applied.how : null;
              return (
                // The list only grows at its end: the position is the identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: append-only conversation.
                <div key={i} className={m.role === 'user' ? `${s.turn} ${s.turnUser}` : s.turn}>
                  <span className={s.turnWho}>{m.role === 'user' ? c.you : c.ai}</span>
                  {m.mail && m.mail.id !== before ? <MailTile mail={m.mail} /> : null}
                  {m.searches?.length ? (
                    <ul className={s.searches} aria-label={ta.search.searchesLabel}>
                      {m.searches.map((q, k) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: append-only, a query may come twice.
                        <li key={k}>{ta.search.searched(q)}</li>
                      ))}
                    </ul>
                  ) : null}
                  {m.content ? (
                    <p className={s.bubble}>
                      {m.role === 'assistant' ? <CitedText content={m.content} cited={m.cited} /> : m.content}
                    </p>
                  ) : writing ? (
                    <p role="status" className={s.chatHint}>
                      {m.searches?.length ? ta.search.searching : c.thinking}
                    </p>
                  ) : null}
                  {m.found ? <FoundList found={m.found} /> : null}
                  {m.role === 'assistant' && m.content && !writing && !m.found ? (
                    <>
                      <div className={s.turnActions}>
                        {actions.map((a) => (
                          <UiButton
                            key={a.id}
                            onPress={() => {
                              a.run(plainCitations(m.content));
                              setApplied({ index: i, how: a.id });
                            }}
                          >
                            {a.label}
                          </UiButton>
                        ))}
                        <UiButton
                          onPress={() => {
                            void navigator.clipboard
                              ?.writeText(plainCitations(m.content))
                              .then(() => setApplied({ index: i, how: 'copied' }));
                          }}
                        >
                          {done === 'copied' ? c.copied : c.copy}
                        </UiButton>
                      </div>
                      {done && done !== 'copied' ? (
                        <p role="status" className={s.chatHint}>
                          {actions.find((a) => a.id === done)?.done}
                        </p>
                      ) : null}
                    </>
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
            {joined ? (
              <div className={s.tile} data-joined="">
                {joined.mail ? <IconMail size="sm" /> : <IconCompose size="sm" />}
                <span className={s.tileText}>
                  <span className={s.tileTitle}>{joined.title}</span>
                  {joined.mail ? <span className={s.tileSub}>{senderOf(joined.mail)}</span> : null}
                </span>
                {joined.onRemove ? (
                  <IconButton
                    size="sm"
                    aria-label={c.detach}
                    icon={<IconClose size="sm" />}
                    onPress={() => {
                      joined.onRemove?.();
                      input.current?.focus();
                    }}
                  />
                ) : null}
              </div>
            ) : null}
            <div className={s.chatField}>
              <textarea
                ref={input}
                className={s.chatInput}
                aria-label={c.inputLabel}
                placeholder={placeholder}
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
                <IconButton size="sm" aria-label={c.stop} icon={<IconStop size="sm" />} onPress={stop} />
              ) : (
                <IconButton
                  size="sm"
                  className={s.chatSend}
                  aria-label={c.send}
                  icon={<IconSend size="sm" />}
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

const senderOf = (m: AiFoundMessage) => m.fromName || m.fromEmail || ta.search.noSender;

/** The mail a question was asked about, on its turn: a press opens it again. */
function MailTile({ mail }: { mail: AiFoundMessage }) {
  return (
    <Link
      className={s.tile}
      href={`${folderHref(mail.accountId, mail.folder)}?${new URLSearchParams({ m: mail.id })}`}
    >
      <IconMail size="sm" />
      <span className={s.tileText}>
        <span className={s.tileTitle}>{mail.subject?.trim() || ta.dock.noSubject}</span>
        <span className={s.tileSub}>{senderOf(mail)}</span>
      </span>
    </Link>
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

/** An answer with its `[m1]` marks as links to the messages cited; a mark the server did not give is dropped. */
export function CitedText({
  content,
  cited,
}: {
  content: string;
  cited: readonly AiFoundMessage[] | undefined;
}) {
  return citationPieces(content, cited).map((p, i) =>
    'text' in p ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one text, in order.
      <span key={i}>{p.text}</span>
    ) : (
      <Link
        // biome-ignore lint/suspicious/noArrayIndexKey: the same message may be cited twice.
        key={i}
        className={s.cite}
        href={`${folderHref(p.cite.accountId, p.cite.folder)}?${new URLSearchParams({ m: p.cite.id })}`}
      >
        <span className={s.citeFrom}>{p.cite.fromName || p.cite.fromEmail || ta.search.noSender}</span>
        <span className={s.citeSubject}>{p.cite.subject?.trim() || ta.dock.noSubject}</span>
        <span className={s.citeDate}>{shortDate(p.cite.date)}</span>
      </Link>
    ),
  );
}

/** The messages search mode found: each opens in its folder, as from the list. */
function FoundList({ found }: { found: readonly AiFoundMessage[] }) {
  if (found.length === 0) return <p className={s.chatHint}>{ta.search.none}</p>;
  return (
    <ul className={s.found} aria-label={ta.search.foundLabel(found.length)}>
      {found.map((m) => (
        <li key={m.id}>
          <Link
            className={s.foundItem}
            href={`${folderHref(m.accountId, m.folder)}?${new URLSearchParams({ m: m.id })}`}
            data-unread={m.isRead ? undefined : ''}
          >
            <span className={s.foundTop}>
              <span className={s.foundFrom}>{m.fromName || m.fromEmail || ta.search.noSender}</span>
              <span className={s.foundDate}>{shortDate(m.date)}</span>
            </span>
            <span className={s.foundSubject}>
              {m.subject?.trim() || ta.dock.noSubject}
              {m.hasAttachments ? <span className="sr-only">{ta.search.attachment}</span> : null}
            </span>
            {m.snippet ? <span className={s.foundSnippet}>{m.snippet}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
