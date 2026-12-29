// The search of the header: a field over every conversation of the user (chat.search), results under it with the
// author, where it was said, when, and an excerpt with the hit marked. A click opens the message in its
// conversation (`/chat?c=<conversation>&m=<seq>`: the page reads older pages until it is there).
import type { ChatMessage } from '@plimail/contract';
import { CHAT_SEARCH_MAX, CHAT_SEARCH_MIN, splitLegacyChatQuote } from '@plimail/contract';
import { plainText } from '@plimail/contract/chat-markdown';
import { IconButton, IconClose, IconSearch } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { formatDate } from '../../i18n/core.ts';
import { useChatSearch, useConversations } from './api.ts';
import { ChannelIcon } from './ChannelIcon.tsx';
import s from './Chat.module.css';
import { snippet } from './model.ts';
import { tc } from './strings.ts';

const DEBOUNCE_MS = 300;

/** `markdown`: said in a posts channel, whose texts are Markdown: its marks are not part of what it says. */
function excerptOf(m: ChatMessage, markdown: boolean): string {
  if (m.text.trim() !== '')
    return markdown ? plainText(m.text) : (splitLegacyChatQuote(m.text)?.text ?? m.text);
  // A voice note is found by what was said: show that.
  const said = m.attachments.find((a) => a.voice?.transcript.text)?.voice?.transcript.text;
  return said ? `🎤 ${said}` : m.attachments.map((a) => a.filename).join(', ');
}

export function ChatSearch() {
  const navigate = useNavigate();
  const conversations = useConversations().data?.conversations ?? [];
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);
  // A click or a focus outside the search closes the results.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const typed = text.trim();
  const long = q.length >= CHAT_SEARCH_MIN;
  const search = useChatSearch(q, long);
  const messages = long ? (search.data?.messages ?? []) : [];
  const go = (m: ChatMessage) => {
    setOpen(false);
    setText('');
    setQ('');
    void navigate({ to: '/chat', search: { c: m.conversationId, m: m.seq } });
  };

  return (
    <div ref={root} className={s.searchBox}>
      <div className={s.searchField}>
        <IconSearch size="sm" />
        <input
          type="search"
          className={s.searchInput}
          aria-label={tc.searchMessages}
          placeholder={tc.searchMessagesPlaceholder}
          maxLength={CHAT_SEARCH_MAX}
          autoComplete="off"
          spellCheck={false}
          value={text}
          aria-controls={listId}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              if (text) {
                e.stopPropagation();
                setText('');
              }
            }
          }}
        />
        {text !== '' && (
          <IconButton
            size="sm"
            icon={<IconClose size="sm" />}
            aria-label={tc.searchClear}
            onPress={() => {
              setText('');
              setQ('');
            }}
          />
        )}
      </div>
      {open && typed !== '' && (
        <section id={listId} className={s.searchPanel} aria-label={tc.searchResults}>
          {typed.length < CHAT_SEARCH_MIN && <p className={s.searchNote}>{tc.searchMin(CHAT_SEARCH_MIN)}</p>}
          {long && search.isError && <p className={s.searchNote}>{tc.searchError}</p>}
          {long && (search.isPending || q !== typed) && !search.isError && (
            <p className={s.searchNote}>{tc.loading}</p>
          )}
          {long && search.isSuccess && q === typed && messages.length === 0 && (
            <p className={s.searchNote}>{tc.searchNone}</p>
          )}
          {messages.length > 0 && (
            <>
              <p className={s.searchCount} role="status">
                {tc.searchResultCount(messages.length, search.data?.hasMore ?? false)}
              </p>
              <ul className={s.searchList}>
                {messages.map((m) => {
                  const c = conversations.find((x) => x.id === m.conversationId);
                  const part = snippet(excerptOf(m, c?.posts === true), q);
                  return (
                    <li key={m.id}>
                      <button type="button" className={s.searchResult} onClick={() => go(m)}>
                        <span className={s.resultHead}>
                          <span className={s.resultAuthor}>{m.authorName}</span>
                          <span className={s.resultWhere}>
                            {c?.kind === 'team' && <ChannelIcon id={c.id} posts={c.posts} size={14} />}
                            {c?.name}
                          </span>
                          <time className={s.resultTime} dateTime={m.createdAt}>
                            {formatDate(m.createdAt, { day: 'numeric', month: 'short' })}
                          </time>
                        </span>
                        <span className={s.resultText}>
                          {part.before}
                          {part.hit && <mark className={s.hit}>{part.hit}</mark>}
                          {part.after}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}
