// The Discussions screen: the open conversation in the centre (messages by person and day, older pages read on
// the way up, the composer at the bottom) and its members and webhooks on the right. The list of conversations
// is in the left column (ChatNav.tsx). Only for a user in an organisation; anyone else goes to the mail.
import type { ChatCard as Card, ChatConversation, ChatMessage } from '@plimail/contract';
import { cx, EmptyState, IconButton, IconSettings } from '@plimail/ui';
import { Navigate, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatDate } from '../../i18n/core.ts';
import { useLanguage } from '../../i18n/react.ts';
import {
  flatten,
  useChatMe,
  useConversationMembers,
  useConversations,
  useMarkRead,
  useMembers,
  useMessages,
  useTeams,
} from './api.ts';
import s from './Chat.module.css';
import { Avatar } from './ChatNav.tsx';
import { Composer } from './Composer.tsx';
import { TeamDialog } from './Dialogs.tsx';
import { IconHash, IconPeople } from './icons.tsx';
import { dayOf, groupMessages, splitMentions } from './model.ts';
import { tc } from './strings.ts';
import { Webhooks } from './Webhooks.tsx';

export function ChatPage() {
  useLanguage();
  const me = useChatMe();
  const search = useSearch({ strict: false }) as { c?: string };
  const conversations = useConversations(!!me.data?.org);
  const navigate = useNavigate();
  const list = conversations.data?.conversations;
  const current = list?.find((c) => c.id === search.c);
  const first = list?.[0];

  // No conversation asked for (or one the user lost): the first one opens.
  // Not while the list is read again: a conversation just created or opened is not in the old one yet.
  const settled = !conversations.isFetching;
  useEffect(() => {
    if (settled && list && !current && first)
      void navigate({ to: '/chat', search: { c: first.id }, replace: true });
  }, [settled, list, current, first, navigate]);

  if (me.isPending) return <div className={s.page} />;
  if (!me.data?.org) return <Navigate to="/mail" replace />;
  if (!current) {
    return (
      <div className={s.page}>
        <div className={s.blank}>
          {list && list.length === 0 && (
            <EmptyState level={1} title={tc.emptyTitle} description={tc.pickConversation} />
          )}
        </div>
      </div>
    );
  }
  return (
    <Conversation
      key={current.id}
      conversation={current}
      selfId={me.data.userId}
      isAdmin={me.data.role === 'admin'}
    />
  );
}

function dayLabel(day: string, now = new Date()): string {
  if (day === dayOf(now.toISOString())) return tc.today;
  if (day === dayOf(new Date(now.getTime() - 86_400_000).toISOString())) return tc.yesterday;
  return formatDate(`${day}T12:00:00`, { weekday: 'long', day: 'numeric', month: 'long' });
}

const timeOf = (iso: string) => formatDate(iso, { hour: '2-digit', minute: '2-digit' });

function Conversation({
  conversation,
  selfId,
  isAdmin,
}: {
  conversation: ChatConversation;
  selfId: string;
  isAdmin: boolean;
}) {
  const id = conversation.id;
  const history = useMessages(id);
  const members = useConversationMembers(id).data?.members ?? [];
  const orgMembers = useMembers().data?.members ?? [];
  const teams = useTeams(isAdmin && conversation.kind === 'team');
  const markRead = useMarkRead();
  const [details, setDetails] = useState(true);
  const [editing, setEditing] = useState(false);
  const navigate = useNavigate();
  const messages = useMemo(() => flatten(history.data?.pages), [history.data]);
  const days = useMemo(() => groupMessages(messages), [messages]);
  const usernames = useMemo(() => members.map((m) => m.username), [members]);
  const self = members.find((m) => m.id === selfId)?.username;
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const before = useRef<{ height: number; top: number } | null>(null);
  const last = messages.at(-1);

  // The read mark follows the last message shown, once per message.
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!last || marked.current === last.seq) return;
    if (BigInt(last.seq) <= BigInt(conversation.lastReadSeq) && conversation.unread === 0) return;
    marked.current = last.seq;
    markRead.mutate({ id, seq: last.seq });
  }, [last, id, conversation.lastReadSeq, conversation.unread, markRead]);

  // At the bottom, a new message keeps the view at the bottom; an older page keeps the messages in place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the messages change, reads the DOM only
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (before.current) {
      el.scrollTop = el.scrollHeight - before.current.height + before.current.top;
      before.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const loadOlder = () => {
    const el = scroller.current;
    if (!history.hasNextPage || history.isFetchingNextPage || !el) return;
    before.current = { height: el.scrollHeight, top: el.scrollTop };
    void history.fetchNextPage();
  };

  const team = teams.data?.teams.find((x) => x.id === id);
  const title = conversation.kind === 'team' ? `#${conversation.name}` : conversation.name;

  return (
    <div className={s.page}>
      <section className={s.centre} aria-label={title}>
        <header className={s.head}>
          <span className={s.headIcon}>
            {conversation.kind === 'team' ? (
              <IconHash />
            ) : (
              <Avatar name={conversation.name} online={conversation.peer?.online ?? false} small />
            )}
          </span>
          <h1 className={s.headTitle}>
            {conversation.kind === 'team' ? conversation.name : conversation.name}
          </h1>
          {conversation.kind === 'team' && members.length > 0 && (
            <span className={s.headSub}>{tc.membersCount(members.length)}</span>
          )}
          <span className={s.headTools}>
            {team && (
              <IconButton icon={<IconSettings />} aria-label={tc.editTeam} onPress={() => setEditing(true)} />
            )}
            <IconButton
              icon={<IconPeople />}
              aria-label={tc.details}
              aria-pressed={details}
              onPress={() => setDetails(!details)}
            />
          </span>
        </header>
        <div
          ref={scroller}
          className={s.scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (el.scrollTop < 120) loadOlder();
          }}
        >
          {history.isPending && <p className={s.note}>{tc.loading}</p>}
          {history.isError && (
            <p className={s.note}>
              {tc.loadError}{' '}
              <button type="button" className={s.linkButton} onClick={() => void history.refetch()}>
                {tc.retry}
              </button>
            </p>
          )}
          {history.hasNextPage ? (
            <button
              type="button"
              className={s.older}
              onClick={loadOlder}
              disabled={history.isFetchingNextPage}
            >
              {history.isFetchingNextPage ? tc.loading : tc.older}
            </button>
          ) : (
            history.isSuccess && <p className={s.note}>{tc.start}</p>
          )}
          <ol className={s.days} aria-label={title}>
            {days.map((d) => (
              <li key={d.day} className={s.day}>
                <h2 className={s.dayLabel}>
                  <span>{dayLabel(d.day)}</span>
                </h2>
                {d.groups.map((g) => (
                  <article
                    key={g.key}
                    className={s.group}
                    aria-label={`${g.authorName}, ${timeOf(g.messages[0]?.createdAt ?? '')}`}
                  >
                    <Avatar name={g.authorName} />
                    <div className={s.groupBody}>
                      <div className={s.groupHead}>
                        <span className={s.author}>{g.authorName}</span>
                        {g.webhook && <span className={s.hookBadge}>{tc.webhookBadge}</span>}
                        <time className={s.time} dateTime={g.messages[0]?.createdAt}>
                          {timeOf(g.messages[0]?.createdAt ?? '')}
                        </time>
                      </div>
                      {g.messages.map((m) => (
                        <MessageView key={m.id} message={m} usernames={usernames} self={self} />
                      ))}
                    </div>
                  </article>
                ))}
              </li>
            ))}
          </ol>
        </div>
        <Composer
          conversationId={id}
          name={title}
          members={members.filter((m) => m.id !== selfId)}
          onSent={() => {
            stick.current = true;
          }}
        />
      </section>
      {details && (
        <aside className={s.details} aria-label={tc.details}>
          <h2 className={s.detailsTitle}>
            {tc.members} <span className={s.headSub}>{members.length || ''}</span>
          </h2>
          <ul className={s.memberList}>
            {members.map((m) => (
              <li key={m.id} className={s.memberRow}>
                <Avatar name={m.displayName ?? m.username} online={m.online} small />
                <span className={s.memberName}>
                  {m.displayName ?? m.username}
                  {m.id === selfId ? ` (${tc.you})` : ''}
                </span>
                <span className={s.pickUser}>@{m.username}</span>
              </li>
            ))}
          </ul>
          {conversation.kind === 'team' && <Webhooks conversationId={id} />}
        </aside>
      )}
      {editing && team && (
        <TeamDialog
          team={team}
          members={orgMembers}
          selfId={selfId}
          onClose={() => setEditing(false)}
          onDeleted={() => void navigate({ to: '/chat', search: {} })}
        />
      )}
    </div>
  );
}

function MessageView({
  message,
  usernames,
  self,
}: {
  message: ChatMessage;
  usernames: readonly string[];
  self: string | undefined;
}) {
  const parts = message.webhook ? [{ text: message.text }] : splitMentions(message.text, usernames, self);
  const text = (
    <p className={s.text}>
      {parts.map((p, i) =>
        p.mention ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move
          <mark key={i} className={cx(s.mention, p.mention.self && s.mentionSelf)}>
            {p.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
  if (!message.card) return <div className={s.message}>{text}</div>;
  return (
    <div className={s.message}>
      <WebhookCard card={message.card}>{text}</WebhookCard>
    </div>
  );
}

const statusClass = { ok: s.dotOk, warn: s.dotWarn, bad: s.dotBad } as const;

export function WebhookCard({ card, children }: { card: Card; children: React.ReactNode }) {
  return (
    <div
      className={cx(s.card, card.status && s[`card_${card.status}`])}
      data-status={card.status ?? undefined}
    >
      {(card.title || card.status) && (
        <div className={s.cardHead}>
          {card.status && (
            <span
              className={cx(s.dot, statusClass[card.status])}
              role="img"
              aria-label={tc.status[card.status]}
            />
          )}
          {card.title && <span className={s.cardTitle}>{card.title}</span>}
        </div>
      )}
      {children}
      {card.fields.length > 0 && (
        <dl className={s.fields}>
          {card.fields.map((f, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one card never move
            <div key={i} className={s.fieldRow}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
