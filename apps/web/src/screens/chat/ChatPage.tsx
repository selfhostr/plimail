// The Discussions screen: the open conversation in the centre (messages by person and day, older pages read on
// the way up, the composer at the bottom) and its members and webhooks on the right. The list of conversations
// is in the left column (ChatNav.tsx). Only for a user in an organisation; anyone else goes to the mail.

import { ApiError } from '@plimail/client';
import type { ChatConversation, ChatMessage } from '@plimail/contract';
import { CHAT_TEXT_MAX } from '@plimail/contract';
import { Button, cx, EmptyState, IconButton, IconChevronLeft, IconSettings } from '@plimail/ui';
import { Navigate, useNavigate, useRouterState, useSearch } from '@tanstack/react-router';
import {
  type KeyboardEvent,
  memo,
  Suspense,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Heading } from 'react-aria-components';
import { setActiveConversation } from '../../app/activeConversation.ts';
import { lazy } from '../../app/lazyFile.tsx';
import { registerLongList } from '../../app/longLists.ts';
import { useLookedAt } from '../../app/lookedAt.ts';
import { BigEmoji } from '../../emoji/BigEmoji.tsx';
import { emojiOnly } from '../../emoji/emojiOnly.ts';
import { formatDate } from '../../i18n/core.ts';
import { useLanguage } from '../../i18n/react.ts';
import { useLatestFn } from '../mail/latestFn.ts';
import { GifLinks, MessageAttachments } from './Attachments.tsx';
import { AuthorAvatar, AuthorName } from './AuthorCard.tsx';
import { Avatar } from './Avatar.tsx';
import {
  type ChatMember,
  flatten,
  messagesKey,
  statusOfMember,
  useChatMe,
  useConversationMembers,
  useConversations,
  useDeleteMessage,
  useEditMessage,
  useMembers,
  useMessages,
  useReact,
  useWebhooks,
} from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import b from './Bots.module.css';
import { useBots } from './botsApi.ts';
import { ChannelIcon } from './ChannelIcon.tsx';
import s from './Chat.module.css';
import { ChatSearch } from './ChatSearch.tsx';
import { Composer, type ComposerBots } from './Composer.tsx';
import { ChatModal, ConfirmDialog, TeamDialog } from './Dialogs.tsx';
import { dayLabel } from './dayLabel.ts';
import { ExternalTag } from './ExternalTag.tsx';
import { failureText } from './failure.ts';
import { IconBot, IconEdit, IconHash, IconHelp, IconPeople, IconReply } from './icons.tsx';
import { LinkPreviews, soleLink } from './LinkPreviews.tsx';
import {
  dayOf,
  groupMessages,
  legacyQuoteIn,
  plainText,
  repliedTo,
  type ShownReply,
  seenUpTo,
  shownAsOriginal,
  textParts,
} from './model.ts';
import { tb } from './moreStrings.ts';
import { PostMenu, PostsPanel } from './Posts.tsx';
import { PushBanner } from './PushBanner.tsx';
import { MessageMenu, ReactionChips, ReactionPicker } from './Reactions.tsx';
import { RoomView } from './RoomView.tsx';
import { ReplyLine, useAnswering } from './reply/Reply.tsx';
import { useScrollView } from './scrollView.ts';
import { tc } from './strings.ts';
import { ToLatest } from './ToLatest.tsx';
import { useAutoGrow } from './useAutoGrow.ts';
import { useReadMark } from './useReadMark.ts';
import { WebhookCard } from './WebhookCard.tsx';
import { Webhooks } from './Webhooks.tsx';

const BotHelp = lazy(() => import('./BotHelp.tsx').then((m) => ({ default: m.BotHelp })));
const NO_BOTS: never[] = [];

export function ChatPage() {
  useLanguage();
  const me = useChatMe();
  const search = useSearch({ strict: false }) as { c?: string; m?: string; room?: string };
  const conversations = useConversations(!!me.data?.org);
  const navigate = useNavigate();
  const list = conversations.data?.conversations;
  const current = list?.find((c) => c.id === search.c);
  const first = list?.find((c) => !c.hidden);
  // A `room` in the address means nothing on a server without voice rooms: the chat opens as usual.
  const roomId = me.data?.features.rooms ? search.room : undefined;

  // No conversation asked for (or one the user lost): the first one opens.
  // Not while the list is read again: a conversation just created or opened is not in the old one yet.
  const settled = !conversations.isFetching;
  // Closed on purpose (marked as unread): opening another one, or it again, would read it.
  const closed = useRouterState({ select: ({ location }) => location.state.chatClosed === true });
  const asked = search.c;
  useEffect(() => {
    if (!settled || !list || current || roomId) return;
    if (first && !closed) void navigate({ to: '/chat', search: { c: first.id }, replace: true });
    // The one asked for is gone and there is no other: the address does not keep it.
    else if (!first && asked) void navigate({ to: '/chat', replace: true });
  }, [settled, list, current, first, navigate, roomId, closed, asked]);

  if (me.isPending) return <div className={s.page} />;
  if (!me.data?.org) return <Navigate to="/mail" replace />;
  if (roomId) return <RoomView key={roomId} roomId={roomId} selfId={me.data.userId} />;
  if (!current) {
    return (
      <div className={s.page}>
        <div className={s.blank}>
          {list && !first && (
            <EmptyState
              level={1}
              icon={<IconHash />}
              title={tc.emptyTitle}
              description={tc.noConversationDescription}
            />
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
      target={search.m}
    />
  );
}

const timeOf = (iso: string) => formatDate(iso, { hour: '2-digit', minute: '2-digit' });

/** The members as the messages name them: the same list while no name changes, whoever goes online or away. */
function useNames(members: readonly Pick<ChatMember, 'id' | 'username' | 'displayName'>[]) {
  const key = JSON.stringify(members.map((m) => [m.id, m.username, m.displayName]));
  return useMemo(
    () =>
      (JSON.parse(key) as [string, string, ChatMember['displayName']][]).map(
        ([id, username, displayName]) => ({ id, username, displayName }),
      ),
    [key],
  );
}

function Conversation({
  conversation,
  selfId,
  isAdmin,
  target,
}: {
  conversation: ChatConversation;
  selfId: string;
  isAdmin: boolean;
  /** `seq` of a message to bring into view (a search result): older pages are read until it is there. */
  target: string | undefined;
}) {
  const id = conversation.id;
  // The server holds this conversation's pushes back while it is open on a visible page (specs/ws.md#activity).
  useEffect(() => {
    setActiveConversation(id);
    return () => setActiveConversation(null);
  }, [id]);
  // A search result opens the page centred on its message (`around`); it stays until the user goes back to the
  // latest messages (the address loses `m` once the message is in view).
  const [held, setHeld] = useState(target);
  const around = target ?? held;
  const history = useMessages(id, around);
  const members = useConversationMembers(id).data?.members ?? [];
  const orgMembers = useMembers().data?.members ?? [];
  const react = useReact(id);
  const deleteMessage = useDeleteMessage(id);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [reactError, setReactError] = useState<string | null>(null);
  const [answered, setAnswered] = useAnswering(id);
  const [replyKey, setReplyKey] = useState(0);
  // The members column starts closed on a phone: the messages need the width.
  const [details, setDetails] = useState(() => typeof window === 'undefined' || window.innerWidth >= 800);
  const [editing, setEditing] = useState(false);
  const [settings, setSettings] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // The post open in a posts channel: the header carries its back arrow and its menu.
  const [openPost, setOpenPostState] = useState<string | null>(null);
  // The message of that post being edited where it stands (the post itself, or one of its replies).
  const [editPost, setEditPost] = useState<string | null>(null);
  const setOpenPost = (postId: string | null) => {
    setEditPost(null);
    setOpenPostState(postId);
  };
  // Each time the conversation is entered, also from itself: its row in the column, a notification.
  const [visit, setVisit] = useState(0);
  const here = useRouterState({
    select: ({ location: l }) =>
      l.pathname === '/chat' && (l.search as { c?: string }).c === id ? l.state.__TSR_key : undefined,
  });
  const entered = useRef(here);
  useEffect(() => {
    if (!here || entered.current === here) return;
    entered.current = here;
    setVisit((n) => n + 1);
    // Back to the list, on the newest post; not under someone who is editing.
    if (!editPost) setOpenPostState(null);
  }, [here, editPost]);
  const navigate = useNavigate();
  const inBotChannel = conversation.bots === true;
  const bots = useBots(true).data?.bots ?? NO_BOTS;
  const botChannel = useConversations().data?.conversations.find((c) => c.bots === true);
  const composerBots = useMemo<ComposerBots | undefined>(
    () =>
      bots.length > 0 || inBotChannel
        ? {
            list: bots,
            here: inBotChannel,
            channel: botChannel ? { id: botChannel.id, name: botChannel.name } : null,
            goToChannel: (channelId) => void navigate({ to: '/chat', search: { c: channelId } }),
          }
        : undefined,
    [bots, inBotChannel, botChannel, navigate],
  );
  const messages = useMemo(() => flatten(history.data?.pages), [history.data]);
  const days = useMemo(() => groupMessages(messages, inBotChannel), [messages, inBotChannel]);
  const names = useNames(members);
  // A reply starts its group, so what it answers goes by the key of the group (its first message).
  const replies = useMemo(() => {
    const out = new Map<string, ShownReply>();
    for (const m of messages) {
      const to = repliedTo(m, messages, names);
      if (to) out.set(m.id, to);
    }
    return out;
  }, [messages, names]);
  // As it is now: the message being answered may be edited or deleted meanwhile.
  const original = answered && (messages.find((m) => m.id === answered.id) ?? answered);
  const usernames = useMemo(() => names.map((m) => m.username), [names]);
  const self = members.find((m) => m.id === selfId)?.username;
  const scroller = useRef<HTMLDivElement>(null);
  const seqs = useMemo(() => messages.map((m) => m.seq), [messages]);
  const view = useScrollView({ key: `chat:${id}`, scroller, attr: 'data-seq', ids: seqs, hold: !!target });
  const stick = view.stuck;
  // After a lost connection the conversation is read again: only its newest messages, for who is at its end.
  const atEnd = useEffectEvent(() => stick.current && !around && editingId === null);
  useEffect(() => registerLongList({ queryKey: messagesKey(id), pages: 1, atStart: () => atEnd() }), [id]);
  const last = messages.at(-1);

  // The read mark follows the last message shown, once per message, while someone can be looking at the page. An open
  // post shows only its own replies: what else comes in the channel stays unread until the list is back.
  const lookedAt = useLookedAt();
  // A channel not opened yet is marked even with nothing unread. Remembered for the visit: the dot goes at the first try,
  // and a mark that failed is still sent again. With no message at all, the mark is "0".
  const [openedNew, setOpenedNew] = useState(false);
  if (conversation.isNew && !openedNew) setOpenedNew(true);
  const empty = openedNew && history.isSuccess && !history.isFetching && !last;
  const seen = empty
    ? '0'
    : openPost
      ? seenUpTo(messages, conversation.lastReadSeq, selfId, openPost)
      : last?.seq;
  // Not on a view of older messages: the newest one shown is not the newest of the conversation.
  const canMark = lookedAt && !!seen && !history.hasPreviousPage;
  const isNews =
    !!seen && (openedNew || BigInt(seen) > BigInt(conversation.lastReadSeq) || conversation.unread > 0);
  useReadMark(id, canMark && isNews ? seen : undefined);

  const keepAtEnd = view.watch;

  const loadNewer = () => {
    if (history.hasPreviousPage && !history.isFetchingPreviousPage) void history.fetchPreviousPage();
  };

  const loadOlder = () => {
    if (!history.hasNextPage || history.isFetchingNextPage || !scroller.current) return;
    view.beforeOlder();
    void history.fetchNextPage();
  };

  // A search result: the page centred on the message is read (`around`), then the message is brought to the
  // middle and flashed. A message that is not in it (another conversation, gone) is said so.
  const found = target ? messages.find((m) => m.seq === target) : undefined;
  useEffect(() => {
    if (target) setHeld(target);
  }, [target]);
  useEffect(() => {
    if (target && history.isSuccess && !history.isFetching && !found) setMissing(true);
  }, [target, found, history.isSuccess, history.isFetching]);
  useEffect(() => {
    if (!target || !found) return;
    stick.current = false;
    const el = scroller.current?.querySelector(`[data-seq="${found.seq}"]`);
    el?.scrollIntoView?.({ block: 'center' });
    setFlash(found.seq);
    void navigate({ to: '/chat', search: { c: id }, replace: true });
  }, [target, found, id, navigate, stick]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(t);
  }, [flash]);

  /** Brings a message into view and marks it for a moment; one that is not read yet is opened like a search result. */
  const showMessage = (seq: string) => {
    const el = scroller.current?.querySelector(`[data-seq="${seq}"]`);
    if (!el) return void navigate({ to: '/chat', search: { c: id, m: seq } });
    stick.current = false;
    el.scrollIntoView?.({ block: 'center' });
    setFlash(seq);
  };
  const answer = (m: ChatMessage) => {
    setAnswered(m);
    setReplyKey((k) => k + 1);
  };

  const toggleReaction = (messageId: string, emoji: string, add: boolean) => {
    setReactError(null);
    react.mutate(
      { messageId, emoji, add },
      { onError: (err) => setReactError(failureText(err, tc.reactionFailed)) },
    );
  };

  // The creator of a team and the organisation admins manage it (rename, members, delete); any member may
  // open its webhooks. A team is its conversation, so its members are the conversation's: `chat.teams` (admin
  // only) is not needed. Not offered before the members are read, or the dialog would start from an empty list.
  const manager = isAdmin || (conversation.createdBy ?? null) === selfId;
  // A webhook's message is deleted by a manager of its team or by the person who made that webhook: the webhooks
  // are read only where one shows (a posts channel, or a loaded webhook message), and not for a manager.
  const hasWebhooks = useChatMe().data?.features.createChannels !== false;
  // The rule of who edits what is the contract's. The server never tells a person that they are external: inside a
  // conversation, « cannot create channels » is what they have in common (chat.me `features.createChannels`).
  const viewer = {
    userId: selfId,
    orgAdmin: isAdmin,
    external: !hasWebhooks,
    postsSince: conversation.postsSince,
  };
  const hookManager = conversation.kind === 'team' && !inBotChannel && manager;
  const showsHooks =
    conversation.kind === 'team' &&
    !inBotChannel &&
    hasWebhooks &&
    !manager &&
    (!!conversation.posts || messages.some((m) => m.webhook));
  const hooks = useWebhooks(id, showsHooks).data?.webhooks;
  const mineHooks = useMemo(() => new Set((hooks ?? []).filter((h) => h.mine).map((h) => h.id)), [hooks]);
  // The same functions for as long as the conversation is open: the messages are drawn again only when they change.
  const onShow = useLatestFn(showMessage);
  const onReact = useLatestFn(toggleReaction);
  const onReply = useLatestFn(answer);
  const team =
    conversation.kind === 'team' && manager && members.length > 0
      ? { id, name: conversation.name, memberIds: members.map((m) => m.id), posts: conversation.posts }
      : undefined;
  const title =
    conversation.kind === 'team' && !conversation.posts ? `#${conversation.name}` : conversation.name;

  return (
    <div className={s.page}>
      <section className={s.centre} aria-label={title}>
        <PushBanner />
        <header className={s.head}>
          {conversation.posts && openPost ? (
            <IconButton
              icon={<IconChevronLeft size="md" />}
              aria-label={tc.posts.back}
              onPress={() => setOpenPost(null)}
            />
          ) : (
            <span className={s.headIcon}>
              {inBotChannel ? (
                <IconBot />
              ) : conversation.kind === 'team' ? (
                <ChannelIcon id={conversation.id} posts={conversation.posts} size={24} />
              ) : (
                <Avatar
                  name={conversation.name}
                  userId={conversation.peer?.id}
                  online={conversation.peer?.online ?? false}
                  small
                />
              )}
            </span>
          )}
          <h1 className={s.headTitle}>{conversation.name}</h1>
          <ExternalTag of={conversation.peer} />
          {inBotChannel && <span className={s.headSub}>{tb.channelSub}</span>}
          {conversation.kind === 'team' && !inBotChannel && !openPost && members.length > 0 && (
            <span className={s.headSub}>{tc.membersCount(members.length)}</span>
          )}
          {conversation.kind === 'direct' && conversation.peer && (
            <span className={s.headSub}>{tc.statuses[statusOfMember(conversation.peer)]}</span>
          )}
          <span className={s.headTools}>
            {conversation.posts && openPost && (
              <PostMenu
                conversationId={id}
                postId={openPost}
                viewer={viewer}
                manager={hookManager}
                mineHooks={mineHooks}
                onDeleted={() => setOpenPost(null)}
                onEdit={() => setEditPost(openPost)}
              />
            )}
            <ChatSearch />
            {inBotChannel && (
              <IconButton
                icon={<IconHelp />}
                aria-label={tb.help}
                aria-haspopup="dialog"
                onPress={() => setHelpOpen(true)}
              />
            )}
            {conversation.kind === 'team' && hasWebhooks && (
              <IconButton
                icon={<IconSettings />}
                aria-label={tc.teamSettings}
                onPress={() => setSettings(true)}
              />
            )}
            <IconButton
              icon={<IconPeople />}
              aria-label={tc.details}
              aria-pressed={details}
              onPress={() => setDetails(!details)}
            />
          </span>
        </header>
        {conversation.posts ? (
          <PostsPanel
            conversationId={id}
            name={title}
            members={members}
            selfId={selfId}
            viewer={viewer}
            manager={hookManager}
            mineHooks={mineHooks}
            open={openPost}
            onOpen={setOpenPost}
            visit={visit}
            editing={editPost}
            onEditing={setEditPost}
            onEditPost={(postId) => {
              setOpenPostState(postId);
              setEditPost(postId);
            }}
          />
        ) : (
          <>
            <div className={s.scrollFrame}>
              <div
                ref={scroller}
                className={s.scroller}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  view.onScroll();
                  if (el.scrollTop < 120) loadOlder();
                  if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) loadNewer();
                }}
              >
                {missing && !found && (
                  <p className={s.note} role="status">
                    {tc.searchMissing}
                  </p>
                )}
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
                  history.isSuccess &&
                  (messages.length > 0 ? (
                    <p className={s.note}>{tc.start}</p>
                  ) : (
                    <div className={s.emptyConversation}>
                      {inBotChannel ? (
                        <BotAvatar />
                      ) : (
                        <Avatar name={conversation.name} userId={conversation.peer?.id} plain />
                      )}
                      <h2 className={s.emptyTitle}>
                        {inBotChannel ? tb.emptyTitle : tc.emptyConversationTitle}
                      </h2>
                      <p className={s.emptyText}>
                        {inBotChannel
                          ? tb.emptyText
                          : conversation.kind === 'team'
                            ? tc.emptyTeam(conversation.name)
                            : tc.emptyDirect(conversation.name)}
                      </p>
                    </div>
                  ))
                )}
                <Days
                  days={days}
                  today={dayOf(new Date().toISOString())}
                  label={title}
                  listRef={keepAtEnd}
                  replies={replies}
                  usernames={usernames}
                  self={self}
                  selfId={selfId}
                  conversationId={id}
                  flash={flash}
                  editingId={editingId}
                  hookManager={hookManager}
                  mineHooks={mineHooks}
                  onShow={onShow}
                  onEdit={setEditingId}
                  onDelete={setDeleting}
                  onReact={onReact}
                  onReply={onReply}
                />
              </div>
              {(view.far || around) && (
                <ToLatest
                  label={tc.toLastMessage}
                  count={view.newer}
                  onPress={() => {
                    if (around) {
                      setHeld(undefined);
                      stick.current = true;
                    } else view.toEnd(true);
                  }}
                />
              )}
            </div>
            {reactError && (
              <p className={cx(s.note, s.error)} role="alert">
                {reactError}
              </p>
            )}
            <Composer
              conversationId={id}
              name={title}
              members={members.filter((m) => m.id !== selfId)}
              reply={
                original
                  ? {
                      key: replyKey,
                      id: original.id,
                      to: shownAsOriginal(original),
                      onCancel: () => setAnswered(null),
                    }
                  : undefined
              }
              bots={composerBots}
              onSent={() => {
                stick.current = true;
                setHeld(undefined);
              }}
            />
          </>
        )}
      </section>
      {details && (
        <aside className={s.details} aria-label={tc.details}>
          <h2 className={s.detailsTitle}>
            {tc.members} <span className={s.headSub}>{members.length || ''}</span>
          </h2>
          <ul className={s.memberList}>
            {members.map((m) => (
              <li key={m.id} className={s.memberRow}>
                <Avatar name={m.displayName ?? m.username} userId={m.id} online={m.online} small />
                <span className={s.memberText}>
                  <span className={s.memberName}>
                    {m.displayName ?? m.username}
                    {m.id === selfId ? ` (${tc.you})` : ''}
                  </span>
                </span>
                <ExternalTag of={m} />
                <span className={s.pickUser}>@{m.username}</span>
              </li>
            ))}
          </ul>
        </aside>
      )}
      {helpOpen && (
        <Suspense fallback={null}>
          <BotHelp
            bots={bots}
            isAdmin={isAdmin}
            onClose={() => setHelpOpen(false)}
            onManage={() => {
              setHelpOpen(false);
              void navigate({ to: '/settings/admin/$page', params: { page: 'bots' } });
            }}
          />
        </Suspense>
      )}
      {settings && (
        <ChatModal onClose={() => setSettings(false)} wide>
          <Heading slot="title" className={s.dialogTitle}>
            <ChannelIcon id={conversation.id} posts={conversation.posts} /> {tc.teamSettings} ·{' '}
            {conversation.name}
          </Heading>
          {team && (
            <div>
              <Button
                onPress={() => {
                  setSettings(false);
                  setEditing(true);
                }}
              >
                {tc.editTeam}
              </Button>
            </div>
          )}
          <Webhooks conversationId={id} />
          <div className={s.actions}>
            <Button onPress={() => setSettings(false)}>{tc.close}</Button>
          </div>
        </ChatModal>
      )}
      {deleting && (
        <ConfirmDialog
          title={tc.deleteMessageTitle}
          text={tc.deleteMessageText}
          action={tc.delete}
          onConfirm={() => deleteMessage.mutateAsync(deleting.id)}
          onClose={() => setDeleting(null)}
        />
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

/** A webhook's message may be deleted by the manager of its team, or by who made that webhook. */
const mayDeleteHook = (m: ChatMessage, manager: boolean, mine: ReadonlySet<string>) =>
  m.webhook && !m.deletedAt && (manager || (m.webhookId != null && mine.has(m.webhookId)));

/**
 * The messages, by day and by author. Apart from the rest of the conversation, so that they are not all drawn again
 * when something beside them changes: a member who comes online, the composer, the scrolling.
 */
const Days = memo(function Days({
  days,
  today,
  label,
  listRef,
  replies,
  usernames,
  self,
  selfId,
  conversationId,
  flash,
  editingId,
  hookManager,
  mineHooks,
  onShow,
  onEdit,
  onDelete,
  onReact,
  onReply,
}: {
  days: ReturnType<typeof groupMessages>;
  /** The day it is, which the others are named after (« Hier »). */
  today: string;
  label: string;
  listRef: (list: HTMLElement | null) => (() => void) | undefined;
  replies: ReadonlyMap<string, ShownReply>;
  usernames: readonly string[];
  self: string | undefined;
  selfId: string;
  conversationId: string;
  flash: string | null;
  editingId: string | null;
  hookManager: boolean;
  mineHooks: ReadonlySet<string>;
  onShow: (seq: string) => void;
  onEdit: (id: string | null) => void;
  onDelete: (message: ChatMessage) => void;
  onReact: (messageId: string, emoji: string, add: boolean) => void;
  onReply: (message: ChatMessage) => void;
}) {
  return (
    <ol ref={listRef} className={s.days} aria-label={label}>
      {days.map((d) => (
        <li key={d.day} className={s.day}>
          <h2 className={s.dayLabel}>
            <span>{dayLabel(d.day, new Date(`${today}T12:00:00`))}</span>
          </h2>
          {d.groups.map((g) => (
            <article
              key={g.key}
              className={cx(s.group, replies.has(g.key) && s.groupReply)}
              aria-label={`${g.authorName}, ${timeOf(g.messages[0]?.createdAt ?? '')}`}
            >
              {replies.has(g.key) && <ReplyLine to={replies.get(g.key) as ShownReply} onOpen={onShow} />}
              {g.bot ? (
                <BotAvatar />
              ) : (
                <AuthorAvatar name={g.authorName} userId={g.messages[0]?.authorId ?? undefined} />
              )}
              <div className={s.groupBody}>
                <div className={s.groupHead}>
                  {g.bot ? (
                    <span className={s.author}>{g.authorName}</span>
                  ) : (
                    <AuthorName name={g.authorName} userId={g.messages[0]?.authorId ?? undefined} />
                  )}
                  {g.webhook && <span className={s.hookBadge}>{tc.webhookBadge}</span>}
                  {g.bot && <span className={b.badge}>{tb.badge}</span>}
                  <time className={s.time} dateTime={g.messages[0]?.createdAt}>
                    {timeOf(g.messages[0]?.createdAt ?? '')}
                  </time>
                </div>
                {g.messages.map((m, i) => (
                  <MessageView
                    key={m.id}
                    message={m}
                    usernames={usernames}
                    self={self}
                    selfId={selfId}
                    conversationId={conversationId}
                    bot={g.bot}
                    showTime={i > 0}
                    flash={flash === m.seq}
                    editing={editingId === m.id}
                    onEdit={() => onEdit(m.id)}
                    onEditDone={() => onEdit(null)}
                    canDelete={mayDeleteHook(m, hookManager, mineHooks)}
                    onDelete={() => onDelete(m)}
                    onReact={onReact}
                    onReply={onReply}
                  />
                ))}
              </div>
            </article>
          ))}
        </li>
      ))}
    </ol>
  );
});

function MessageView({
  message,
  usernames,
  self,
  selfId,
  conversationId,
  bot,
  showTime,
  flash,
  editing,
  canDelete,
  onEdit,
  onEditDone,
  onDelete,
  onReact,
  onReply,
}: {
  message: ChatMessage;
  usernames: readonly string[];
  self: string | undefined;
  selfId: string;
  conversationId: string;
  /** Written by a bot: edited in place, never marked as edited, no tools of an author. */
  bot: boolean;
  /** The follow-up messages of a group carry their time in the gutter, visible on hover. */
  showTime: boolean;
  /** Brought into view by a search result: marked for a moment. */
  flash: boolean;
  /** The text is being edited in place. */
  editing: boolean;
  /** A webhook's message the caller may delete (a manager, or the creator of the webhook). */
  canDelete: boolean;
  onEdit: () => void;
  onEditDone: () => void;
  onDelete: () => void;
  onReact: (messageId: string, emoji: string, add: boolean) => void;
  onReply: (message: ChatMessage) => void;
}) {
  const time = showTime && (
    <time className={s.hoverTime} dateTime={message.createdAt}>
      {timeOf(message.createdAt)}
    </time>
  );
  // A deleted message keeps its place, without text, files, reactions or tools.
  if (message.deletedAt) {
    return (
      <div className={s.message} data-seq={message.seq}>
        {time}
        <p className={s.deletedText}>{tc.deleted}</p>
      </div>
    );
  }
  // The GIF links of the text are shown as pictures below it: the text keeps what is left. The quote of an answer made
  // by an older app is the line above the message.
  const shown = message.webhook
    ? message.text
    : plainText(
        legacyQuoteIn(message)?.text ?? message.text,
        message.gifs.map((g) => g.url),
      );
  const parts = textParts(shown, usernames, self, !message.webhook);
  const editedMark =
    message.editedAt && !bot ? (
      <span
        className={s.edited}
        title={tc.editedTitle(
          formatDate(message.editedAt, {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          }),
        )}
      >
        {message.editedBy ? tc.editedBy(message.editedBy.name) : tc.edited}
      </span>
    ) : null;
  // Emoji alone (nothing else on the message): drawn large.
  const big =
    !message.webhook &&
    !bot &&
    !message.card &&
    message.attachments.length === 0 &&
    message.gifs.length === 0 &&
    (message.previews ?? []).length === 0
      ? emojiOnly(shown)
      : null;
  const link = message.card ? null : soleLink(shown, message.previews);
  const text = link ? null : big ? (
    <div className={s.text}>
      <BigEmoji emoji={big} />
      {editedMark}
    </div>
  ) : shown === '' ? (
    editedMark && <p className={s.text}>{editedMark}</p>
  ) : (
    <p className={cx(s.text, (message.previews?.length ?? 0) > 0 && s.withCards)}>
      {parts.map((p, i) =>
        p.mention ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move
          <mark key={i} className={cx(s.mention, p.mention.self && s.mentionSelf)}>
            {p.text}
          </mark>
        ) : p.href ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer" className={s.mdLink}>
            {p.text}
          </a>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move
          <span key={i}>{p.text}</span>
        ),
      )}
      {editedMark}
    </p>
  );
  // Only the author edits or deletes, and never a webhook's message.
  const own = !message.webhook && message.authorId === selfId;
  const mine = (emoji: string) => message.reactions.some((r) => r.emoji === emoji && r.me);
  return (
    <div className={cx(s.message, flash && s.flash)} data-seq={message.seq}>
      {time}
      <span className={s.messageTools} role="toolbar" aria-label={tc.messageActions}>
        <ReactionPicker onPick={(emoji) => onReact(message.id, emoji, !mine(emoji))} />
        <button
          type="button"
          className={s.toolButton}
          aria-label={tc.replyTo}
          onClick={() => onReply(message)}
        >
          <IconReply />
        </button>
        {own && (
          <button type="button" className={s.toolButton} aria-label={tc.edit} onClick={onEdit}>
            <IconEdit />
          </button>
        )}
        <MessageMenu
          text={shown}
          onEdit={own ? onEdit : undefined}
          onDelete={own || canDelete ? onDelete : undefined}
        />
      </span>
      {editing ? (
        <MessageEditor message={message} conversationId={conversationId} onDone={onEditDone} />
      ) : message.card ? (
        <WebhookCard card={message.card}>{text}</WebhookCard>
      ) : (
        text
      )}
      <MessageAttachments
        attachments={message.attachments}
        conversationId={conversationId}
        author={message.authorName}
      />
      <GifLinks gifs={message.gifs} />
      <LinkPreviews
        previews={message.previews}
        conversationId={conversationId}
        messageId={message.id}
        own={own}
        link={link}
      />
      {link && editedMark && <p className={s.text}>{editedMark}</p>}
      <ReactionChips
        reactions={message.reactions}
        selfId={selfId}
        onToggle={(emoji, add) => onReact(message.id, emoji, add)}
      />
    </div>
  );
}

/**
 * The text of one's own message, edited where it stands: Enter saves, Shift+Enter goes to a new line, Escape (or
 * Cancel) leaves it as it was. An unchanged text is not sent. The server refuses an empty text on a message
 * without files, and an edit of a message deleted meanwhile.
 */
function MessageEditor({
  message,
  conversationId,
  onDone,
}: {
  message: ChatMessage;
  conversationId: string;
  onDone: () => void;
}) {
  const edit = useEditMessage(conversationId);
  // The quote of an old answer is not on the screen: it stays as it is, before the text being edited.
  const quote = legacyQuoteIn(message);
  const [text, setText] = useState(quote?.text ?? message.text);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();

  // Focus at the end of the text, and grow with it.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useAutoGrow(field, text);

  const save = () => {
    if (edit.isPending) return;
    const typed = text.replace(/^\s*\n/, '').trimEnd();
    if (typed === '' && message.attachments.length === 0) return setError(tc.editEmpty);
    const next = quote && typed !== '' ? quote.prefix + typed : typed;
    if (next === message.text) return onDone();
    if (next.length > CHAT_TEXT_MAX) return setError(tc.tooLong(CHAT_TEXT_MAX));
    setError(null);
    edit.mutate(
      { messageId: message.id, text: next },
      {
        onSuccess: onDone,
        onError: (err) =>
          setError(
            err instanceof ApiError && err.code === 'chat_message_deleted'
              ? tc.editGone
              : failureText(err, tc.editFailed),
          ),
      },
    );
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onDone();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save();
    }
  };

  return (
    <div className={s.editor}>
      <textarea
        ref={field}
        className={s.editorField}
        rows={1}
        value={text}
        aria-label={tc.editField}
        aria-describedby={hintId}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
      />
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      <div className={s.editorBar}>
        <span id={hintId} className={s.editorHint}>
          {tc.editHint}
        </span>
        <Button onPress={onDone}>{tc.cancel}</Button>
        <Button variant="primary" isDisabled={edit.isPending} onPress={save}>
          {tc.save}
        </Button>
      </div>
    </div>
  );
}
