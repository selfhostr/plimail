import { Button, EmptyState, IconStar, Skeleton } from '@plimail/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  type DragEvent,
  type MouseEvent,
  memo,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AccountDot, type AccountMark } from '../../accounts/AccountDot.tsx';
import { firstScreenReady } from '../../app/firstScreen.ts';
import { useLeaving } from '../../motion/leaving.ts';
import { Marked } from '../../search/Highlight.tsx';
import { t } from '../../strings.ts';
import { categoryColor, categoryOf } from './actions/categories.ts';
import x from './actions/Extra.module.css';
import { useExtra } from './actions/ExtraHost.tsx';
import { IconAttachment, IconMuted, IconPin } from './actions/icons.tsx';
import { xt } from './actions/strings.ts';
import { type Target, targetOf } from './actions/target.ts';
import type { Row } from './cache.ts';
import { Favicon } from './Favicon.tsx';
import { SenderFrame } from './SenderFrame.tsx';
import { avatarEmail, fullDate, participants, rowLabel, rowTime } from './format.ts';
import { type Handled, HandledMark, handledLabel, handledOf } from './HandledMark.tsx';
import { IconCheck, IconConversation } from './icons.tsx';
import type { Entry, GroupInfo, Item } from './items.ts';
import { isListKey } from './keyboard.ts';
import { LabelChips } from './labels/LabelChips.tsx';
import { useLabelMap } from './labels/labels.ts';
import s from './MessageList.module.css';
import { usePreferences } from './queries.ts';
import { snoozeWhen } from './snooze.tsx';

export type ListProps = {
  items: Item[];
  status: 'pending' | 'error' | 'success';
  onRetry: () => void;
  /** Replaces the generic failure text (a search says why it failed). */
  errorText?: string;
  /** Replaces the empty folder text (a search says that nothing matched). */
  emptyText?: { title: string; hint: string };
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  nextPageError: boolean;
  fetchNextPage: () => void;
  selectedId: string | undefined;
  cursorId: string | undefined;
  /** Bumped to move the keyboard focus to the cursor's row. */
  focusRequest: number;
  onOpen: (id: string) => void;
  hrefFor: (id: string) => string;
  onCursor: (id: string) => void;
  /** ↑ ↓ Début Fin Page↑ Page↓ in the list: `from` is the row the key was pressed on, `page` how many rows fit. */
  onListKey: (key: string, from: string | undefined, page: number) => void;
  /** Shift+↑ ↓: grow or shrink the selection with the cursor. */
  onExtendKey: (key: string, from: string | undefined) => void;
  onStar: (entry: Entry) => void;
  /** Messages picked for a bulk action. */
  checked: ReadonlySet<string>;
  /** Ctrl/Cmd click or the square: `toggle`; Shift click: `range`; Ctrl+Shift click: `rangeAdd`. */
  onPick: (entry: Entry, mode: PickMode) => void;
  onDragStart: (e: DragEvent, entry: Entry) => void;
  onDragEnd: () => void;
  /** The square of a conversation's header: its mails of the folder are picked, or put back. */
  onPickGroup?: (group: GroupInfo) => void;
  /** The conversation's header is dragged: its mails of the folder go, the sent replies stay. */
  onDragGroup?: (e: DragEvent, group: GroupInfo) => void;
  /** « Voir les N autres » of a long conversation. */
  onExpand?: (threadId: string, firstHidden: string) => void;
  /** The pointer rests on a row, or presses it: its message can be fetched ahead of the click. */
  onPrefetch?: (id: string) => void;
  ownAddresses: ReadonlySet<string>;
  /** Account colours, given where several mailboxes share the list: each row then says which one. */
  accountMarks?: ReadonlyMap<string, AccountMark>;
  now: Date;
};

/** Heights before measuring; rows are then measured as laid out, fractions included. A conversation has a third line. */
const estimate = (item: Item | undefined) =>
  item?.kind === 'day'
    ? 33
    : item?.kind === 'group'
      ? 36
      : item?.kind === 'more'
        ? 36
        : item?.kind === 'row' && item.count > 1
          ? 79
          : 61;

export function MessageList(props: ListProps) {
  // The virtualizer is one mutable object: the compiler would memoize what it returns and freeze the list.
  'use no memo';
  const { status } = props;
  // A mail that leaves (archived, moved, deleted) folds away over a moment instead of vanishing.
  const { items, folding } = useLeaving(props.items);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => estimate(items[i]),
    getItemKey: (i) => items[i]?.key ?? i,
    measureElement: (el) => el.getBoundingClientRect().height,
    overscan: 8,
  });
  const virtualItems = virtualizer.getVirtualItems();

  const { hasNextPage, isFetchingNextPage, nextPageError, fetchNextPage } = props;
  const lastIndex = virtualItems.at(-1)?.index ?? -1;
  // Two screens ahead, so that a fast scroll finds the next rows already there.
  useEffect(() => {
    if (lastIndex >= items.length - 30 && hasNextPage && !isFetchingNextPage && !nextPageError)
      fetchNextPage();
  }, [lastIndex, items.length, hasNextPage, isFetchingNextPage, nextPageError, fetchNextPage]);

  const { focusRequest, cursorId } = props;
  // Only a new request moves the focus; a list refresh must not steal it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the request alone, see above
  useEffect(() => {
    if (!focusRequest || !cursorId) return;
    const index = items.findIndex((it) => it.kind === 'row' && it.entry.id === cursorId);
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: 'auto' });
    let tries = 0;
    let frame = 0;
    const focus = () => {
      const link = [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-msg-link]') ?? [])].find(
        (el) => el.dataset.msgLink === cursorId,
      );
      if (link) link.focus({ preventScroll: true });
      else if (tries++ < 5) frame = requestAnimationFrame(focus);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

  // Once per new list, not on every scrolled frame: the list may hold tens of thousands of items.
  const { ids, firstId } = useMemo(
    () => ({
      ids: new Set(items.flatMap((it) => (it.kind === 'row' ? [it.entry.id] : []))),
      firstId: items.find((it) => it.kind === 'row')?.key,
    }),
    [items],
  );
  const tabStopId = [cursorId, props.selectedId, firstId].find((id) => id !== undefined && ids.has(id));
  const on = useHandlers(props);
  const { ownAddresses, accountMarks, now, hrefFor, selectedId, checked } = props;
  // What every row shares: a row re-renders when this or its own state changes, not when the cursor moves elsewhere.
  const shared = useMemo<Shared>(
    () => ({ ownAddresses, accountMarks, now, hrefFor, on }),
    [ownAddresses, accountMarks, now, hrefFor, on],
  );
  // The list is on screen, its rows (or its error, or its empty state): the page's other work waited for this. Where
  // it cannot be measured (hidden, or no layout) it counts as drawn at once.
  const rowsDrawn = virtualItems.length;
  useEffect(() => {
    if (status === 'error') return firstScreenReady();
    if (status !== 'success') return;
    const el = scrollRef.current;
    if (items.length === 0 || rowsDrawn > 0 || !el || el.clientHeight === 0) firstScreenReady();
  }, [status, items.length, rowsDrawn]);
  const view = (item: Item) => {
    const id = item.kind === 'row' ? item.entry.id : undefined;
    if (item.kind === 'group') {
      const all = item.group.entries.length > 0 && item.group.entries.every((e) => checked.has(e.id));
      return <ItemView item={item} shared={shared} selected={false} checked={all} tabStop={false} />;
    }
    return (
      <ItemView
        item={item}
        shared={shared}
        selected={id !== undefined && id === selectedId}
        checked={id !== undefined && checked.has(id)}
        tabStop={id !== undefined && id === tabStopId}
      />
    );
  };

  if (status === 'pending') return <ListSkeleton />;
  if (status === 'error') {
    return (
      <div className={s.state}>
        <p role="alert" className={s.stateText}>
          {props.errorText ?? t.messages.listError}
        </p>
        <Button onPress={props.onRetry}>{t.retry}</Button>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        level={2}
        title={props.emptyText?.title ?? t.messages.empty}
        description={props.emptyText?.hint ?? t.messages.emptyHint}
      />
    );
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the rows are the focusable elements; this only hears their arrow keys
    <div
      ref={scrollRef}
      className={s.scroll}
      onKeyDown={(e) => {
        if (e.defaultPrevented || !(e.target instanceof HTMLElement)) return;
        if (
          (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
          e.shiftKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          if (e.target.closest('input, textarea, select, [role="menu"], [role="listbox"]')) return;
          e.preventDefault();
          props.onExtendKey(e.key, e.target.closest<HTMLElement>('[data-row]')?.dataset.row);
          return;
        }
        if (!isListKey(e)) return;
        // A menu or a field inside a row keeps its own arrows.
        if (e.target.closest('input, textarea, select, [role="menu"], [role="listbox"]')) return;
        e.preventDefault();
        const from = e.target.closest<HTMLElement>('[data-row]')?.dataset.row;
        props.onListKey(
          e.key,
          from,
          Math.max(Math.floor((scrollRef.current?.clientHeight ?? 0) / 61) - 1, 1),
        );
      }}
    >
      <div className={s.inner} style={{ height: virtualizer.getTotalSize() }}>
        {virtualItems.map((v) => {
          const item = items[v.index];
          if (!item) return null;
          return (
            <div
              key={v.key}
              ref={virtualizer.measureElement}
              data-index={v.index}
              className={s.item}
              style={{ transform: `translateY(${v.start}px)` }}
            >
              {folding.has(item.key) ? (
                <div className={s.folding} inert aria-hidden="true">
                  <div>{view(item)}</div>
                </div>
              ) : (
                view(item)
              )}
            </div>
          );
        })}
      </div>
      {isFetchingNextPage ? (
        <p role="status" className={s.more}>
          {t.messages.loadingMore}
        </p>
      ) : nextPageError ? (
        <div className={s.more}>
          <p role="alert" className={s.stateText}>
            {t.messages.listError}
          </p>
          <Button onPress={fetchNextPage}>{t.retry}</Button>
        </div>
      ) : null}
    </div>
  );
}

type Handlers = Required<
  Pick<
    ListProps,
    | 'onOpen'
    | 'onCursor'
    | 'onStar'
    | 'onPick'
    | 'onDragStart'
    | 'onDragEnd'
    | 'onPrefetch'
    | 'onPickGroup'
    | 'onDragGroup'
    | 'onExpand'
  >
> & {
  /** The pointer enters (an id) or leaves (null) a row. */
  onHover: (id: string | null) => void;
};

type Shared = {
  ownAddresses: ReadonlySet<string>;
  accountMarks: ReadonlyMap<string, AccountMark> | undefined;
  now: Date;
  hrefFor: (id: string) => string;
  on: Handlers;
};

/** How long the pointer rests on a row before its message is fetched: a pointer crossing the list fetches nothing. */
const HOVER_PREFETCH_MS = 100;

/**
 * The list's callbacks under one identity that never changes, each calling the latest one given: the screen makes
 * new ones on every cursor move, and a row that got them would re-render with it. Called from events only.
 */
function useHandlers(props: ListProps): Handlers {
  const latest = useRef(props);
  useInsertionEffect(() => {
    latest.current = props;
  });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const [on] = useState<Handlers>(() => ({
    onOpen: (id) => latest.current.onOpen(id),
    onCursor: (id) => latest.current.onCursor(id),
    onStar: (entry) => latest.current.onStar(entry),
    onPick: (entry, mode) => latest.current.onPick(entry, mode),
    onDragStart: (e, entry) => latest.current.onDragStart(e, entry),
    onDragEnd: () => latest.current.onDragEnd(),
    onPickGroup: (group) => latest.current.onPickGroup?.(group),
    onDragGroup: (e, group) => latest.current.onDragGroup?.(e, group),
    onExpand: (threadId, first) => latest.current.onExpand?.(threadId, first),
    onPrefetch: (id) => {
      clearTimeout(timer.current);
      latest.current.onPrefetch?.(id);
    },
    onHover: (id) => {
      clearTimeout(timer.current);
      if (id) timer.current = setTimeout(() => latest.current.onPrefetch?.(id), HOVER_PREFETCH_MS);
    },
  }));
  return on;
}

type ViewProps = {
  item: Item;
  shared: Shared;
  selected: boolean;
  checked: boolean;
  tabStop: boolean;
};

// The list opts out of the compiler (see above), so its rows are memoized by hand: an arrow key re-renders the
// row it leaves and the row it reaches, not every row on screen.
const ItemView = memo(function ItemView({ item, shared, ...state }: ViewProps) {
  switch (item.kind) {
    case 'day':
      return <p className={s.day}>{item.label}</p>;
    case 'group':
      return <GroupHead group={item.group} checked={state.checked} on={shared.on} />;
    case 'more':
      return (
        <div className={s.groupFoot} data-frame="foot">
          <button
            type="button"
            className={s.groupMore}
            onClick={() => shared.on.onExpand(item.threadId, item.firstHidden)}
          >
            {t.messages.seeOthers(item.hidden)}
          </button>
        </div>
      );
    case 'row':
      return (
        <MessageRow
          {...state}
          shared={shared}
          group={item.group}
          entry={item.entry}
          target={targetOf(item.row, item.entry, rowThreadId(item.row))}
          from={
            item.group?.sent
              ? t.messages.you
              : item.count > 1
                ? rowParticipants(item.row, shared.ownAddresses)
                : rowSender(item.row, shared.ownAddresses)
          }
          conversation={item.count > 1 ? item.count : null}
          subject={item.group ? item.row.snippet?.trim() || rowSubject(item.row) : rowSubject(item.row)}
          subjectTitle={item.group ? (conversationTitle(item.row) ?? undefined) : undefined}
          date={item.row.date}
          time={
            'snooze_until' in item.row && item.row.snooze_until
              ? t.snooze.until(snoozeWhen(new Date(item.row.snooze_until)))
              : rowTime(item.row.date, shared.now)
          }
          email={rowEmail(item.row, shared.ownAddresses)}
          verified={rowVerified(item.row, shared.ownAddresses)}
          unread={item.unread}
          attachments={item.row.has_attachments}
          handled={handledOf(item.row)}
        />
      );
  }
});

/** The conversation a row of a group belongs to, for the row's spoken name. */
function conversationTitle(row: Row): string | null {
  const c = 'conversation' in row ? row.conversation : undefined;
  return c ? c.subject?.trim() || row.subject?.trim() || t.messages.noSubject : null;
}

/**
 * A conversation's header: its bubble, subject and size, and a square that picks its mails of the folder. The mails
 * of the frame below it are rows of their own; only this header stands for the whole conversation.
 */
function GroupHead({ group, checked, on }: { group: GroupInfo; checked: boolean; on: Handlers }) {
  const title = group.subject || t.messages.noSubject;
  const { openThreadContext } = useExtra();
  const openMenu = (at: { x: number; y: number }) => {
    const entry = group.entries[0];
    if (entry) openThreadContext(threadTarget(group, entry), at);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a mouse shortcut; the square and the menus reach the same actions
    <div
      className={s.groupHead}
      data-frame="head"
      data-checked={checked || undefined}
      draggable={!group.partial}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
        e.preventDefault();
        const box = e.currentTarget.getBoundingClientRect();
        openMenu({ x: box.left + 48, y: box.top + box.height / 2 });
      }}
      onDragStart={(e) => on.onDragGroup(e, group)}
      onDragEnd={on.onDragEnd}
    >
      <span className={s.groupIcon} aria-hidden="true">
        <IconConversation />
      </span>
      <span className={s.groupTitle}>
        <Marked text={title} />
      </span>
      <span className={s.groupCount}>{t.messages.mails(group.count)}</span>
      <button
        type="button"
        className={s.groupPick}
        aria-label={
          group.partial ? t.messages.groupPartial(title) : t.messages.pickGroup(title, group.entries.length)
        }
        aria-pressed={checked}
        aria-disabled={group.partial || undefined}
        title={group.partial ? t.messages.groupPartial(title) : undefined}
        onClick={() => {
          if (!group.partial) on.onPickGroup(group);
        }}
      >
        {checked ? (
          <span className={s.checkSquare}>
            <IconCheck size="sm" />
          </span>
        ) : (
          <span className={s.groupBox} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

/** The conversation as the header's menu acts on it: by its thread, never one of its mails. */
function threadTarget(group: GroupInfo, entry: Entry): Target {
  return {
    entry,
    fromName: null,
    fromEmail: null,
    subject: group.subject,
    category: null,
    pinned: false,
    muted: group.muted,
    threadId: group.threadId,
    listUnsubscribe: null,
    labels: [],
  };
}

/** A thread row shows its newest message: the reply's sender and subject when there is one. */
function rowSender(row: Row, own: ReadonlySet<string>): string {
  const root = rowLabel({ name: row.from_name, email: row.from_email }, row.to_addresses, own);
  if ('reply_from_email' in row && (row.reply_from_email || row.reply_from_name)) {
    // the user's own reply names the other side of the thread, as the root row does
    if (row.reply_from_email && own.has(row.reply_from_email.trim().toLowerCase())) return root;
    return rowLabel({ name: row.reply_from_name, email: row.reply_from_email }, null, own);
  }
  return root;
}

/** "Claire, moi, Marc": the people of a conversation, as far as its row tells them. */
function rowParticipants(row: Row, own: ReadonlySet<string>): string {
  const reply = 'reply_from_email' in row ? { name: row.reply_from_name, email: row.reply_from_email } : null;
  return participants(
    {
      opener: { name: row.from_name, email: row.from_email },
      newest: reply ?? { name: row.from_name, email: row.from_email },
      recipients: [row.to_addresses, row.cc_addresses],
    },
    own,
  );
}

function rowThreadId(row: Row): string | null {
  return 'thread_id' in row && typeof row.thread_id === 'string' ? row.thread_id : null;
}

/**
 * The address whose avatar the row wears: the sender's, or the first recipient's when the message is ours (the
 * Sent folder), whose own domain says nothing. A thread keeps the sender of its newest message.
 */
function rowEmail(row: Row, own: ReadonlySet<string>): string | null {
  const sender = ('reply_from_email' in row ? row.reply_from_email : null) ?? row.from_email;
  return avatarEmail(sender, row.to_addresses, own);
}

/**
 * Whether the server vouches for the sender whose avatar the row draws (specs/api/mail-sender-verified.md): the
 * decoration is drawn only then, and never on the avatar of a recipient (the Sent folder).
 */
function rowVerified(row: Row, own: ReadonlySet<string>): boolean {
  const reply = 'reply_from_email' in row && row.reply_from_email ? row : null;
  const sender = reply ? reply.reply_from_email : row.from_email;
  const shown = rowEmail(row, own);
  if (!shown || !sender || shown.toLowerCase() !== sender.toLowerCase()) return false;
  return (reply ? reply.reply_sender_verified : row.sender_verified) === true;
}

function rowSubject(row: Row): string {
  const reply = 'reply_subject' in row ? row.reply_subject : null;
  return (reply ?? row.subject)?.trim() || t.messages.noSubject;
}

export type PickMode = 'toggle' | 'range' | 'rangeAdd';

function pickMode(e: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>): PickMode {
  return e.shiftKey ? (e.ctrlKey || e.metaKey ? 'rangeAdd' : 'range') : 'toggle';
}

function isPlainClick(e: MouseEvent) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

function MessageRow(
  props: Omit<ViewProps, 'item'> & {
    /** A mail of a framed conversation: it keeps every gesture of a row of its own. */
    group?: { threadId: string; sent: boolean; frame: 'head' | 'mid' | 'foot' } | undefined;
    entry: Entry;
    target: Target;
    /** The sender, or for a conversation its people. */
    from: string;
    /** How many mails the conversation holds; null for a mail on its own. */
    conversation: number | null;
    subject: string;
    /** In a group: the conversation's subject, which the row's spoken name carries. */
    subjectTitle?: string | undefined;
    date: string | null;
    time: string;
    email: string | null;
    /** The server vouches for this sender: the decoration of the person is drawn around the avatar. */
    verified: boolean;
    unread: boolean;
    /** The message, or for a thread row any message of the thread, has files attached. */
    attachments: boolean;
    /** The message was answered, answered to all or forwarded (IMAP `\\Answered`, `$ReplyAll`, `$Forwarded`). */
    handled: Handled | null;
  },
) {
  const {
    entry,
    target,
    from,
    conversation,
    subject,
    time,
    unread,
    attachments,
    handled,
    selected,
    checked,
    group,
  } = props;
  const { on } = props.shared;
  const category = categoryOf(target.category);
  const { openContext } = useExtra();
  const labelNames = useLabelMap();
  const mark = props.shared.accountMarks?.get(entry.accountId);
  // The address beside the name, so a display name cannot pass for someone else's.
  const showAddress = usePreferences().data?.showSenderAddress !== false;
  // A conversation names its people, not one sender: no address beside them.
  const address =
    showAddress &&
    !conversation &&
    !group?.sent &&
    props.email &&
    props.email.toLowerCase() !== from.toLowerCase()
      ? props.email
      : null;
  const label = [
    from,
    subject,
    conversation ? t.messages.conversation(conversation) : null,
    group ? t.messages.inGroup(props.subjectTitle ?? '') : null,
    group?.sent ? t.messages.sent : null,
    time,
    unread ? t.messages.unreadSuffix : null,
    entry.isStarred ? t.messages.starredSuffix : null,
    attachments ? t.messages.attachmentsSuffix : null,
    handled ? handledLabel(handled) : null,
    mark?.name,
    checked ? t.bulk.checkedSuffix : null,
    target.pinned ? xt.pinned : null,
    target.muted ? xt.muted : null,
    category === 'primary' ? null : xt.categories[category],
    ...target.labels.map((id) => labelNames.get(id)?.name ?? null),
  ]
    .filter(Boolean)
    .join(', ');
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a mouse shortcut for "Déplacer vers", which the keyboard reaches from the menus
    <div
      className={s.row}
      data-row={entry.id}
      data-selected={selected || undefined}
      data-checked={checked || undefined}
      data-unread={unread || undefined}
      data-starred={entry.isStarred || undefined}
      data-conversation={conversation ?? undefined}
      data-frame={group?.frame}
      data-sent={group?.sent || undefined}
      draggable
      onContextMenu={(e) => {
        e.preventDefault();
        on.onCursor(entry.id);
        openContext(target, { x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        // The menu key and Shift+F10 open the same menu, beside the row.
        if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
        e.preventDefault();
        const box = e.currentTarget.getBoundingClientRect();
        on.onCursor(entry.id);
        openContext(target, { x: box.left + 48, y: box.top + box.height / 2 });
      }}
      onDragStart={(e) => on.onDragStart(e, entry)}
      onDragEnd={on.onDragEnd}
      onPointerEnter={() => on.onHover(entry.id)}
      onPointerLeave={() => on.onHover(null)}
      onPointerDown={(e) => {
        if (e.button === 0) on.onPrefetch(entry.id);
      }}
    >
      {unread && <span className={s.dot} aria-hidden="true" />}
      <button
        type="button"
        className={s.pick}
        aria-label={t.bulk.pick(from)}
        aria-pressed={checked}
        onClick={(e) => on.onPick(entry, pickMode(e))}
      >
        {checked ? (
          <span className={s.checkSquare}>
            <IconCheck size="sm" />
          </span>
        ) : (
          // A decoration only on a sender the receiving server vouches for: an address alone says nothing.
          <SenderFrame verified={props.verified} email={props.email} size={32}>
            <Favicon email={props.email} />
          </SenderFrame>
        )}
      </button>
      <span className={s.text}>
        <span className={s.fromLine}>
          <span className={s.sender}>
            <a
              draggable={false}
              className={s.link}
              href={props.shared.hrefFor(entry.id)}
              data-msg-link={entry.id}
              aria-label={label}
              aria-current={selected ? 'true' : undefined}
              tabIndex={props.tabStop ? 0 : -1}
              title={fullDate(props.date)}
              onFocus={() => on.onCursor(entry.id)}
              onClick={(e) => {
                if (e.button === 0 && (e.ctrlKey || e.metaKey || e.shiftKey) && !e.altKey) {
                  e.preventDefault();
                  on.onCursor(entry.id);
                  on.onPick(entry, pickMode(e));
                  return;
                }
                if (!isPlainClick(e)) return;
                e.preventDefault();
                on.onCursor(entry.id);
                on.onOpen(entry.id);
              }}
            >
              <Marked text={from} />
            </a>
            {group?.sent ? (
              <span className={s.sentTag} aria-hidden="true">
                {t.messages.sent}
              </span>
            ) : null}
            {/* Beside the link, not in it: the link's name is its label, and the row's overlay still takes the click. */}
            {address ? (
              <span className={s.address} data-sender-address>
                {address}
              </span>
            ) : null}
          </span>
          <button
            type="button"
            className={s.star}
            aria-label={t.messages.star}
            aria-pressed={entry.isStarred}
            onClick={() => on.onStar(entry)}
          >
            <IconStar size="sm" />
          </button>
          {target.pinned || target.muted || category !== 'primary' || attachments || handled ? (
            <span className={s.marks}>
              {category !== 'primary' ? (
                <span
                  className={x.dot}
                  style={{ color: categoryColor[category] }}
                  role="img"
                  aria-label={xt.categories[category]}
                  title={xt.categories[category]}
                />
              ) : null}
              {target.muted ? (
                <span role="img" aria-label={xt.muted} title={xt.muted}>
                  <IconMuted size={12} />
                </span>
              ) : null}
              {target.pinned ? (
                <span role="img" aria-label={xt.pinned} title={xt.pinned}>
                  <IconPin size={12} />
                </span>
              ) : null}
              <HandledMark kind={handled} />
              {attachments ? (
                <span role="img" aria-label={t.messages.attachments} title={t.messages.attachments} data-clip>
                  <IconAttachment size={14} />
                </span>
              ) : null}
            </span>
          ) : null}
          <span className={s.time}>{time}</span>
        </span>
        {mark || target.labels.length > 0 ? (
          <span className={s.subjectLine}>
            <span className={s.subject}>
              <Marked text={subject} />
            </span>
            <LabelChips ids={target.labels} />
            {mark ? (
              <span className={s.account} data-account-mark>
                {mark.color ? <AccountDot color={mark.color} /> : null}
                {mark.name}
              </span>
            ) : null}
          </span>
        ) : (
          <span className={s.subject}>
            <Marked text={subject} />
          </span>
        )}
        {conversation ? (
          // Part of the link's name already: hidden here so that it is not read twice.
          <span className={s.conversation} aria-hidden="true">
            <IconConversation />
            {t.messages.conversation(conversation)}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div role="status" aria-label={t.loading} className={s.scroll}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className={s.row}>
          <span />
          <Skeleton width={32} height={32} />
          <span className={s.text}>
            <Skeleton width={i % 2 ? 140 : 180} />
            <Skeleton width={i % 2 ? 220 : 260} />
          </span>
        </div>
      ))}
    </div>
  );
}
