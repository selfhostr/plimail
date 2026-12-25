// The reading pane of apps/web/e2e/mockups/Main.dc.html: the open message and its conversation (canvas « Fils de
// discussion », C), the toolbar's actions, the remote images bar, attachment previews and the original headers.
import { ApiError, buildPath, route } from '@plimail/client';
import {
  Button,
  EmptyState,
  IconArchive,
  IconButton,
  IconChevronDown,
  IconMail,
  IconTrash,
  Skeleton,
} from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, Suspense, useContext, useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogTrigger,
  Focusable,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Pressable,
  Separator,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { AccountTag, accountMarks } from '../../accounts/AccountDot.tsx';
import { api, useAccounts, useFolders } from '../../app/api.ts';
import {
  AttachmentBlock,
  FindBar,
  InvitationCard,
  load,
  OriginalDialog,
  PgpHost,
  ReadAssistantHost,
  ScanBadge,
} from '../../app/lazy.ts';
import type { PgpPart } from '../../pgp/PgpReader.tsx';
import { useReactions } from '../../reactions/queries.ts';
import { ReactionList, ReactionPicker } from '../../reactions/Reactions.tsx';
import { Marked } from '../../search/Highlight.tsx';
import { type NotifyMenuKey, useNotifyMenu } from '../../settings/notifications/useNotifyMenu.ts';
import { usePatchPreferences } from '../../settings/prefs.ts';
import { folderLabel } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import { usePublishDockMail } from '../ai/dock.ts';
import { textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import { AttachmentPreview } from './AttachmentPreviewLazy.tsx';
import { type ExtraKey, useExtra, useIsJunk } from './actions/ExtraHost.tsx';
import { extraItems, printItems } from './actions/ExtraMenu.tsx';
import { IconAttachment } from './actions/icons.tsx';
import { MenuIcon } from './actions/MenuIcon.tsx';
import { targetOf } from './actions/target.ts';
import ad from './address/AddressMenu.module.css';
import { AddressMenu, type Person } from './address/AddressMenu.tsx';
import { am } from './address/strings.ts';
import { type Attachment, attachmentUrl } from './attachmentFiles.ts';
import { AttachmentJump } from './attachments/AttachmentJump.tsx';
import { useAutoRead } from './autoRead.ts';
import { BodyFrame, type BodyTheme, openLink } from './BodyFrame.tsx';
import type { Detail, ThreadMsg } from './cache.ts';
import { ConfirmDialog } from './Dialogs.tsx';
import { entryOfDetail, type Shown } from './detailEntry.ts';
import {
  accountMarkAddsInfo,
  fileSize,
  fullDate,
  initial,
  readingDate,
  recipientList,
  recipientPeople,
  senderLabel,
  shownSnippet,
  threadTime,
} from './format.ts';
import { HandledMark, handledOf } from './HandledMark.tsx';
import { IconContrast, IconConversation, IconMore, IconReply } from './icons.tsx';
import type { Entry } from './items.ts';
import { useShortcuts } from './keyboard.ts';
import { LabelChips } from './labels/LabelChips.tsx';
import { useLabels } from './labels/labels.ts';
import { MovePopover, type MoveTarget } from './MoveMenu.tsx';
import { notify } from './Notices.tsx';
import pop from './Popover.module.css';
import p from './Popover.module.css';
import {
  type MailActions,
  prefetchMessage,
  remoteImagesMode,
  requireNetwork,
  SNOOZED,
  useBody,
  useMessage,
  usePreferences,
  useThread,
} from './queries.ts';
import s from './ReadingPane.module.css';
import { emptyClass, paneClass } from './ReadingPaneShell.tsx';
import { ReadReceipt } from './Receipt.tsx';
import { appBodyTheme, readReadingTheme, saveReadingTheme } from './readingTheme.ts';
import { attachmentRisk, plainName, type Risk, saveFile } from './safety/attachments.ts';
import { IconShieldCheck } from './safety/icons.tsx';
import type { LinkInfo } from './safety/links.ts';
import {
  type DownloadAsk,
  DownloadDialog,
  ExternalTag,
  LinkDialog,
  LinkStatus,
  SenderNotice,
  SenderSigns,
  useSenderSafety,
} from './safety/Safety.tsx';
import { scansByPart, useAttachmentScan } from './safety/scan.ts';
import { scanText } from './safety/strings.ts';
import { SnoozePopover } from './snooze.tsx';
import { TrackersBlocked } from './trackers/TrackersBlocked.tsx';
import { useHiddenIds } from './undo.ts';

type Props = {
  id: string | undefined;
  /** The open message's thread, from its list row; null when it has none or is not listed. */
  threadId: string | null;
  unified: boolean;
  /** The Snoozed view: "Plus tard" becomes "Réveiller maintenant". */
  snoozed: boolean;
  /** Messages in the open message's thread, from its list row. */
  threadCount: number;
  /**
   * The open mail is one of a conversation kept together in the list: the pane shows all its mails in the list's order,
   * the open one expanded in place, and each mail acts on its own.
   */
  together?: boolean;
  /** The folder the list shows: a mail of the conversation that is elsewhere (archived, sent) says where. */
  listFolder?: string;
  ownAddresses: ReadonlySet<string>;
  now: Date;
  actions: MailActions;
  onArchive: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
  onMove: (entry: Entry, to: MoveTarget) => void;
  /** The message leaves the list (snoozed or woken): the screen moves the cursor and closes the pane. */
  onLeave: (entry: Entry) => void;
  /** Selects a mail of the open conversation in the list; false when it is not in the list. */
  onSelect?: (m: { id: string }) => boolean;
};

/**
 * The open mail tells the pane which theme it is read in: the whole pane (header, margins, body) then takes that
 * theme's tokens, so a light mail is light all over and a dark one is exactly the app's own dark.
 */

export function ReadingPane(props: Props) {
  const { id } = props;
  const pane = useRef<HTMLElement>(null);
  const [find, setFind] = useState<{ key: number } | null>(null);
  // Ctrl/⌘ F searches the open message instead of the page (frames forward their keys to the document).
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if ((e.target as Element | null)?.closest?.('[role=dialog],form')) return;
      e.preventDefault();
      setFind((f) => ({ key: (f?.key ?? 0) + 1 }));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [id]);
  // Another message, another search.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the message is the trigger
  useEffect(() => setFind(null), [id]);
  const message = useMessage(id);
  const detail = message.data?.id === id ? message.data : undefined;
  // The Assistant column talks about the message shown here.
  usePublishDockMail(
    detail
      ? {
          id: detail.id,
          accountId: detail.account_id,
          folder: detail.folder,
          subject: detail.subject,
          fromName: detail.from_name,
          fromEmail: detail.from_email,
          date: detail.date,
          snippet: null,
          isRead: true,
          hasAttachments: detail.has_attachments,
          messageId: detail.message_id,
          thread: detail.thread_id ?? null,
        }
      : null,
  );
  // The assistant is a chunk of its own: asked for as soon as a message is, so that it is there before the message.
  useEffect(() => {
    if (id) void load(ReadAssistantHost);
  }, [id]);

  // Opening a message marks it read as the user's setting says (Réglages > Courrier).
  const { actions } = props;
  useAutoRead(detail, (_id, read) => {
    if (detail) actions.setRead([entryOfDetail(detail)], read);
  });

  return (
    <section ref={pane} className={paneClass} aria-label={t.messages.reading}>
      {find && id ? (
        <Suspense fallback={null}>
          <FindBar pane={pane.current} focusKey={find.key} onClose={() => setFind(null)} />
        </Suspense>
      ) : null}
      {!id ? (
        <div className={emptyClass}>
          <EmptyState
            level={2}
            icon={<IconMail />}
            title={t.messages.noSelection}
            description={t.messages.noSelectionHint}
          />
        </div>
      ) : message.isError && !detail ? (
        <div className={emptyClass}>
          <p role="alert" className={s.error}>
            {message.error instanceof ApiError && message.error.status === 404
              ? t.messages.messageNotFound
              : t.messages.messageError}
          </p>
          <Button onPress={() => void message.refetch()}>{t.retry}</Button>
        </div>
      ) : !detail ? (
        <LoadingArticle />
      ) : (
        // "Rédiger une réponse" opens Écrire on a reply that starts with the assistant's text. The assistant is
        // a lazy chunk: until it is there the pane shows the skeleton, not the message. A message shown meanwhile
        // would be unmounted and mounted again when the chunk arrives (a Suspense fallback and its content are
        // different places in the tree), which closes a menu opened in that gap and reloads the body frame.
        <Suspense fallback={<LoadingArticle />}>
          <ReadAssistantHost
            key={detail.id}
            message={{ id: detail.id, messageId: detail.message_id }}
            onReplyDraft={(text) =>
              openCompose({
                mode: 'reply',
                messageId: detail.id,
                prefill: { html: textToParagraphs(text), text },
              })
            }
          >
            {(assistant) => (
              <Conversation
                key={detail.id}
                detail={detail}
                ai={assistant.panel}
                aiMenu={assistant.menu}
                {...props}
              />
            )}
          </ReadAssistantHost>
        </Suspense>
      )}
    </section>
  );
}

function LoadingArticle() {
  return (
    <div role="status" aria-label={t.loading} className={s.article}>
      <Skeleton width="60%" height={24} />
      <Skeleton width="40%" />
      <Skeleton width="90%" />
    </div>
  );
}

type MenuKey =
  | 'toggleRead'
  | 'snooze'
  | 'unsnooze'
  | 'move'
  | 'original'
  | 'unsubscribe'
  | 'delete'
  | NotifyMenuKey;

const MENU_KEYS: readonly string[] = [
  'toggleRead',
  'snooze',
  'unsnooze',
  'move',
  'original',
  'unsubscribe',
  'notifyThread',
  'notifyVip',
  'delete',
];
const isMenuKey = (key: unknown): key is MenuKey => MENU_KEYS.includes(String(key));

const CardScheme = createContext<(theme: BodyTheme | null) => void>(() => {});

/**
 * A mail's frame. It takes the light or dark theme chosen for the mail it holds (MessageContent says which): the
 * frame's own background changes, and the body sits on it. The page around the frame keeps the app's theme.
 */
function Card({ id, children }: { id: string; children: ReactNode }) {
  const [scheme, setScheme] = useState<BodyTheme | null>(null);
  return (
    <div id={id} tabIndex={-1} className={s.card} data-scheme={scheme ?? undefined}>
      <CardScheme value={setScheme}>{children}</CardScheme>
    </div>
  );
}

/** Reply, Reply all and Forward of one mail: each mail of a conversation has its own, acting on that mail alone. */
function ReplyMenu({ messageId }: { messageId: string }) {
  const m = t.messages;
  return (
    <MenuTrigger>
      <Button className={s.replyButton} icon={<IconReply />} aria-label={m.reply}>
        <IconChevronDown size="sm" />
      </Button>
      <Popover placement="bottom end" className={p.popover}>
        <Menu
          className={p.menu}
          aria-label={m.reply}
          onAction={(key) =>
            openCompose({
              mode: key === 'replyAll' ? 'replyAll' : key === 'forward' ? 'forward' : 'reply',
              messageId,
            })
          }
        >
          <MenuItem id="reply" className={p.item}>
            <MenuIcon name="reply" />
            {m.reply}
          </MenuItem>
          <MenuItem id="replyAll" className={p.item}>
            <MenuIcon name="replyAll" />
            {m.replyAll}
          </MenuItem>
          <MenuItem id="forward" className={p.item}>
            <MenuIcon name="forward" />
            {m.forward}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function Toolbar({
  detail,
  ai,
  actions,
  onArchive,
  onDelete,
  onMove,
  onLeave,
  snoozed,
  now,
  threadId,
  ownAddresses,
  compact = false,
}: Props & {
  detail: Detail | ThreadMsg;
  ai: ReactNode;
  /** A mail of a conversation, folded: Répondre, Transférer and Archiver as buttons, the rest in the menu. */
  compact?: boolean;
}) {
  const entry = entryOfDetail(detail);
  const extra = useExtra();
  const labels = useLabels();
  const target = targetOf(detail, entry, threadId);
  const isJunk = useIsJunk(detail.account_id, detail.folder);
  const notifyMenu = useNotifyMenu({
    // A message alone in its thread has no thread id on its row: its thread key is its own Message-ID.
    threadId: threadId ?? detail.message_id,
    subject: detail.subject,
    fromEmail: detail.from_email,
    own: !!detail.from_email && ownAddresses.has(detail.from_email.toLowerCase()),
  });
  const anchor = useRef<HTMLSpanElement>(null);
  const [popover, setPopover] = useState<'snooze' | 'move' | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [confirmUnsubscribe, setConfirmUnsubscribe] = useState(false);
  const isSnoozed = snoozed || detail.folder === SNOOZED;
  const m = t.messages;

  const onAction = (key: MenuKey) => {
    switch (key) {
      case 'toggleRead':
        actions.setRead([entry], !detail.is_read);
        return;
      case 'snooze':
      case 'move':
        setPopover(key);
        return;
      case 'unsnooze':
        if (!requireNetwork()) return;
        onLeave(entry);
        actions.unsnooze(entry);
        return;
      case 'original':
        setShowOriginal(true);
        return;
      case 'delete':
        onDelete(entry);
        return;
      case 'unsubscribe':
        setConfirmUnsubscribe(true);
        return;
      case 'notifyThread':
      case 'notifyVip':
        notifyMenu.run(key);
        return;
    }
  };

  return (
    <>
      {compact ? (
        <>
          <IconButton
            aria-label={t.thread.replyOne}
            icon={<IconReply />}
            onPress={() => openCompose({ mode: 'reply', messageId: detail.id })}
          />
          <IconButton
            aria-label={t.thread.forwardOne}
            icon={<MenuIcon name="forward" />}
            onPress={() => openCompose({ mode: 'forward', messageId: detail.id })}
          />
        </>
      ) : (
        <ReplyMenu messageId={detail.id} />
      )}
      {ai}
      <IconButton
        aria-label={compact ? t.thread.archiveOne : m.archive}
        icon={<IconArchive />}
        onPress={() => onArchive(entry)}
      />
      {compact ? null : (
        <IconButton aria-label={m.delete} icon={<IconTrash />} onPress={() => onDelete(entry)} />
      )}
      <span ref={anchor} className={s.anchor}>
        <MenuTrigger>
          <IconButton aria-label={m.more} icon={<IconMore />} />
          <Popover placement="bottom end" className={p.popover}>
            <Menu
              className={p.menu}
              onAction={(key) => {
                if (isMenuKey(key)) onAction(key);
                else extra.run(key as ExtraKey, target, isJunk);
              }}
            >
              <MenuItem id="toggleRead" className={p.item}>
                <MenuIcon name={detail.is_read ? 'unread' : 'read'} />
                {detail.is_read ? m.markUnread : m.markRead}
              </MenuItem>
              {isSnoozed ? (
                <MenuItem id="unsnooze" className={p.item}>
                  <MenuIcon name="snooze" />
                  {t.snooze.wake}
                </MenuItem>
              ) : (
                <MenuItem id="snooze" className={p.item}>
                  <MenuIcon name="snooze" />
                  {t.snooze.action}
                </MenuItem>
              )}
              <MenuItem id="move" className={p.item}>
                <MenuIcon name="move" />
                {t.move.action}
              </MenuItem>
              {printItems(target)}
              <Separator className={p.separator} />
              {compact ? (
                <MenuItem id="delete" className={p.item}>
                  <MenuIcon name="trash" />
                  {m.delete}
                </MenuItem>
              ) : null}
              <MenuItem id="original" className={p.item}>
                <MenuIcon name="original" />
                {t.original.action}
              </MenuItem>
              {detail.list_unsubscribe ? (
                <MenuItem id="unsubscribe" className={p.item} isDisabled={!!detail.unsubscribed_at}>
                  <MenuIcon name="unsubscribe" />
                  {detail.unsubscribed_at ? t.unsubscribe.done : t.unsubscribe.action}
                </MenuItem>
              ) : null}
              {extraItems(target, isJunk, (key) => extra.run(key, target, isJunk), 'menu', labels.data ?? [])}
              {notifyMenu.items.length > 0 ? <Separator className={p.separator} /> : null}
              {notifyMenu.items.map((item) => (
                <MenuItem key={item.id} id={item.id} className={p.item}>
                  <MenuIcon name={item.id === 'notifyVip' ? 'vip' : 'bell'} />
                  {item.text}
                </MenuItem>
              ))}
            </Menu>
          </Popover>
        </MenuTrigger>
      </span>
      <SnoozePopover
        now={now}
        triggerRef={anchor}
        isOpen={popover === 'snooze'}
        onOpenChange={(open) => setPopover(open ? 'snooze' : null)}
        onSnooze={(until, label) => {
          if (!requireNetwork()) return;
          onLeave(entry);
          actions.snooze(entry, until, label);
        }}
      />
      <MovePopover
        accountId={detail.account_id}
        current={[{ accountId: detail.account_id, folder: detail.folder }]}
        triggerRef={anchor}
        isOpen={popover === 'move'}
        onOpenChange={(open) => setPopover(open ? 'move' : null)}
        onMove={(target) => onMove(entry, target)}
      />
      {showOriginal ? (
        <Suspense fallback={null}>
          <OriginalDialog id={detail.id} open onClose={() => setShowOriginal(false)} />
        </Suspense>
      ) : null}
      <ConfirmDialog
        open={confirmUnsubscribe}
        title={t.unsubscribe.title}
        body={t.unsubscribe.body(detail.from_name || detail.from_email || '')}
        confirm={t.unsubscribe.confirm}
        onCancel={() => setConfirmUnsubscribe(false)}
        onConfirm={() => {
          setConfirmUnsubscribe(false);
          void unsubscribe(detail.id);
        }}
      />
    </>
  );
}

/** One-click when the sender offers it; otherwise the link opens in a new tab, or the address is given. */
async function unsubscribe(id: string) {
  const u = t.unsubscribe;
  try {
    const res = await api.call(route('mail.unsubscribe'), { params: { id } });
    if (res.type === 'one-click') notify(u.oneClick, 'info');
    else if (res.url) {
      window.open(res.url, '_blank', 'noopener,noreferrer');
      notify(u.opened, 'info');
    } else if (res.mailto) notify(u.mailto(res.mailto.replace(/^mailto:/i, '').split('?')[0] ?? ''), 'info');
    else notify(u.none);
  } catch (err) {
    notify(err instanceof ApiError && err.status === 400 ? u.none : u.error);
  }
}

/** The id of a mail's place in the pane, of the conversation. */
const anchorOf = (id: string) => `mail-${id}`;

/** Newest first; a mail without a date last. */
function byNewest<T extends { date: string | null }>(list: T[]): T[] {
  return [...list].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

/**
 * The conversation: its subject, the open mail in a card, the other mails folded to a line each, newest first. A mail
 * of the conversation that was unread when it was opened is open from the start; a click on a line opens it.
 */
/** More other mails than this fold behind one row. */
const MAX_SHOWN = 4;

function Conversation(props: Props & { detail: Detail; ai: ReactNode; aiMenu: ReactNode }) {
  const { detail, ai, aiMenu, threadId, unified, actions } = props;
  // One row per mail: the list row has no thread, the message names its own. The open mail stays first and the
  // others sit folded under it as context; a click on one that is in the list selects it there.
  const flat = threadId === null;
  // A conversation kept together in the list: every mail in the list's order, the open one expanded where it is, a click
  // on another selecting it in the list; a mail that left the folder (archived, sent) opens where it stands.
  const together = props.together === true && !flat;
  const thread = useThread(threadId ?? detail.thread_id ?? null, unified);
  const hidden = useHiddenIds();
  // A mail archived or moved stays in the conversation, under its new folder, also when the thread is read again before
  // the server has heard of it; one deleted is gone at once.
  const others = (thread.data?.messages ?? []).flatMap((m) => {
    if (m.id === detail.id || (!unified && m.account_id !== detail.account_id)) return [];
    if (together && m.is_draft) return [];
    if (!hidden.has(m.id)) return [m];
    const landing = together ? hidden.get(m.id) : undefined;
    return landing === undefined ? [] : [{ ...m, folder: landing }];
  });
  const all = byNewest<Shown>([detail, ...others]);
  const at = all.indexOf(detail);
  // The list row is the newest mail of its folder; a reply filed elsewhere (Envoyés) can be newer still.
  const newer = flat ? [] : (all.slice(0, at) as ThreadMsg[]);
  const older = flat ? (all.filter((m) => m !== detail) as ThreadMsg[]) : (all.slice(at + 1) as ThreadMsg[]);

  // Which mails were unread when the conversation came: they open by themselves, and stay open once read.
  const [unreadAtOpen, setUnreadAtOpen] = useState<ReadonlySet<string> | null>(null);
  if (unreadAtOpen === null && thread.data) {
    setUnreadAtOpen(new Set(thread.data.messages.filter((m) => !m.is_read).map((m) => m.id)));
  }
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const isOpen = (id: string) =>
    chosen.get(id) ?? (flat || together ? false : (unreadAtOpen?.has(id) ?? false));
  const choose = (m: ThreadMsg, open: boolean) => {
    if ((flat || together) && open && props.onSelect?.(m)) return;
    setChosen((map) => new Map(map).set(m.id, open));
    if (open && !m.is_read) actions.setRead([entryOfDetail(m)], true);
  };

  const threadMessage = (m: ThreadMsg) => (
    <ThreadMessage
      key={m.id}
      {...props}
      m={m}
      together={together}
      open={isOpen(m.id)}
      onOpen={() => choose(m, true)}
      onFold={() => choose(m, false)}
    />
  );
  const timeline = all.length > 1;
  const newest = all[0] ?? detail;
  const people = together ? conversationPeople(all, props.ownAddresses) : '';
  // A long conversation shows its farthest mail and the two nearest to the open one; the rest sits behind one row.
  const [expanded, setExpanded] = useState<{ newer: boolean; older: boolean }>({
    newer: false,
    older: false,
  });
  const fold = (list: ThreadMsg[], side: 'newer' | 'older', label: (n: number) => string) => {
    if (list.length <= MAX_SHOWN || expanded[side]) return list.map(threadMessage);
    // Newer mails come before the open one (the nearest are the last), older ones after it (the nearest are the first).
    const near = side === 'newer' ? list.slice(-2) : list.slice(0, 2);
    const far = side === 'newer' ? list.slice(0, 1) : list.slice(-1);
    const hiddenCount = list.length - 3;
    const more = (
      <button
        key="more"
        type="button"
        className={s.more}
        aria-expanded={false}
        onClick={() => setExpanded((e) => ({ ...e, [side]: true }))}
      >
        {label(hiddenCount)}
      </button>
    );
    return side === 'newer'
      ? [...far.map(threadMessage), more, ...near.map(threadMessage)]
      : [...near.map(threadMessage), more, ...far.map(threadMessage)];
  };

  return (
    <article className={`${s.article} ${s.swapIn}`}>
      <div className={s.subjectRow}>
        <h2 className={s.subject}>
          <Marked text={detail.subject?.trim() || t.messages.noSubject} />
        </h2>
        {timeline ? (
          <Button
            className={s.forwardThread}
            icon={<MenuIcon name="forward" />}
            onPress={() =>
              openCompose({
                mode: 'forwardThread',
                messageId: newest.id,
                // The oldest first: the order they are quoted in.
                thread: [...all].reverse().map((x) => x.id),
              })
            }
          >
            {together ? t.thread.forwardAll(all.length) : t.thread.forward}
          </Button>
        ) : null}
      </div>
      {together && timeline ? (
        <p className={s.between}>
          <IconConversation />
          {t.thread.between(all.length, people)}
        </p>
      ) : null}
      {detail.labels && detail.labels.length > 0 ? (
        <div className={s.labels}>
          <LabelChips ids={detail.labels} max={20} large />
        </div>
      ) : null}
      {thread.isError ? (
        <div className={s.threadError}>
          <p role="alert" className={s.error}>
            {t.messages.threadError}
          </p>
          <Button onPress={() => void thread.refetch()}>{t.retry}</Button>
        </div>
      ) : null}
      {newer.length > 0 ? (
        <section aria-label={t.thread.newer(newer.length)} className={s.older}>
          {fold(newer, 'newer', t.thread.hiddenNewer)}
        </section>
      ) : null}
      <Card id={anchorOf(detail.id)}>
        <MessageView
          {...props}
          m={detail}
          primary
          count={timeline ? 1 : props.threadCount}
          ai={ai}
          toolbar={<Toolbar key={detail.id} {...props} detail={detail} ai={aiMenu} />}
        />
        {together ? <MailFoot {...props} m={detail} /> : null}
      </Card>
      {older.length > 0 ? (
        <section aria-labelledby={`${anchorOf(detail.id)}-older`} className={s.older}>
          <p className={s.separator}>
            <span id={`${anchorOf(detail.id)}-older`}>
              {flat ? t.thread.others(older.length) : t.thread.older(older.length)}
            </span>
          </p>
          {fold(older, 'older', t.thread.hiddenOlder)}
        </section>
      ) : null}
    </article>
  );
}

/** How long the pointer rests on a folded line before its mail is fetched (as a list row does). */
const FOLDED_PREFETCH_MS = 100;

/**
 * Handlers that fetch a mail's message and body when its folded line is about to be opened: the pointer rests on it, it
 * takes focus, or the button goes down (the click follows). One line at a time, so a long conversation sends nothing
 * until the reader aims at a line. Fetching reads nothing as read: only opening does.
 */
function usePrefetchOnIntent(id: string) {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const now = () => {
    clearTimeout(timer.current);
    prefetchMessage(qc, id);
  };
  return {
    onPointerEnter: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => prefetchMessage(qc, id), FOLDED_PREFETCH_MS);
    },
    onPointerLeave: () => clearTimeout(timer.current),
    onFocus: now,
    onPointerDown: now,
  };
}

/** Another mail of the conversation: one line until opened, then a card with its own files under its body. */
function ThreadMessage(
  props: Props & {
    m: ThreadMsg;
    open: boolean;
    onOpen: () => void;
    onFold: () => void;
    /** The conversation is kept together in the list: each mail has its own buttons. */
    together?: boolean;
  },
) {
  const { m, open, onOpen, ownAddresses, now, together } = props;
  const from = senderLabel({ name: m.from_name, email: m.from_email }, ownAddresses);
  const intent = usePrefetchOnIntent(m.id);
  if (open) {
    return (
      <Card id={anchorOf(m.id)}>
        <OpenedMessage {...props} />
        {together ? <MailFoot {...props} m={m} /> : null}
      </Card>
    );
  }
  const line = (
    <button
      id={anchorOf(m.id)}
      type="button"
      className={s.folded}
      aria-expanded={false}
      data-unread={!m.is_read || undefined}
      onClick={onOpen}
      {...intent}
    >
      <span aria-hidden="true" className={s.foldedAvatar}>
        {initial(from)}
      </span>
      <span className={s.foldedWho}>
        <span className={s.foldedFrom}>{from}</span>
        {together ? <FolderTag m={m} listFolder={props.listFolder} /> : null}
      </span>
      <span className={s.foldedSnippet}>{shownSnippet(m.snippet)}</span>
      <span className={s.foldedEnd}>
        {m.has_attachments ? (
          <span className={s.foldedClip} role="img" aria-label={t.messages.attachments}>
            <IconAttachment size={14} />
          </span>
        ) : null}
        <HandledMark kind={handledOf(m)} />
        <time className={s.foldedDate} dateTime={m.date ?? undefined} title={fullDate(m.date)}>
          {threadTime(m.date, now)}
        </time>
      </span>
    </button>
  );
  if (!together) return line;
  return (
    <FoldedWithActions line={line}>
      {() => <Toolbar {...props} detail={m} ai={null} compact />}
    </FoldedWithActions>
  );
}

/**
 * A folded mail's line with its own Répondre, Transférer and Archiver and the menu of the rest beside it: they act on this
 * mail only. The buttons are built when the pointer or the focus first reaches the line, not for every line of a long
 * conversation at once.
 */
function FoldedWithActions({ line, children }: { line: ReactNode; children: () => ReactNode }) {
  const [armed, setArmed] = useState(false);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only arms the buttons inside, which are the controls
    <div
      className={s.foldedWrap}
      onPointerEnter={() => setArmed(true)}
      onMouseEnter={() => setArmed(true)}
      onFocus={() => setArmed(true)}
    >
      {line}
      <span className={s.foldedActions}>{armed ? children() : null}</span>
    </div>
  );
}

/** Where a mail of the conversation is when it is not in the folder the list shows (archived, sent, in the bin). */
function FolderTag({ m, listFolder }: { m: Shown; listFolder?: string | undefined }) {
  const elsewhere = listFolder !== undefined && m.folder !== listFolder;
  const folders = useFolders(m.account_id, elsewhere);
  if (!elsewhere) return null;
  const f = folders.data?.find((x) => x.path === m.folder);
  return <span className={s.folderTag}>{f ? folderLabel(f) : m.folder}</span>;
}

/** « Répondre », « Transférer ce mail », « Archiver ce mail » under an open mail of a conversation: this mail only. */
function MailFoot(props: Props & { m: Shown }) {
  const { m, onArchive } = props;
  return (
    <div className={s.foot}>
      <Button icon={<IconReply />} onPress={() => openCompose({ mode: 'reply', messageId: m.id })}>
        {t.thread.replyOne}
      </Button>
      <Button
        icon={<MenuIcon name="forward" />}
        onPress={() => openCompose({ mode: 'forward', messageId: m.id })}
      >
        {t.thread.forwardOne}
      </Button>
      <Button icon={<IconArchive />} onPress={() => onArchive(entryOfDetail(m))}>
        {t.thread.archiveOne}
      </Button>
      <FolderTag m={m} listFolder={props.listFolder} />
    </div>
  );
}

/** « vous, Camille Rey et Paul Morand »: who wrote in the conversation, the user first. */
function conversationPeople(all: Shown[], own: ReadonlySet<string>): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let you = false;
  for (const m of all) {
    const email = (m.from_email ?? '').trim().toLowerCase();
    if (email && own.has(email)) {
      you = true;
      continue;
    }
    const key = email || (m.from_name ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(senderLabel({ name: m.from_name, email: m.from_email }, own));
  }
  const list = you ? [t.thread.you, ...names] : names;
  return list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} et ${list.at(-1)}`;
}

/** An opened mail of the conversation. One that opened by itself (it was unread) is marked read as the setting says. */
function OpenedMessage(props: Props & { m: ThreadMsg; onFold: () => void; together?: boolean }) {
  const { m, actions } = props;
  useAutoRead(m, () => actions.setRead([entryOfDetail(m)], true));
  return (
    <MessageView
      {...props}
      m={m}
      primary={false}
      count={1}
      onFold={props.onFold}
      toolbar={props.together ? <Toolbar {...props} detail={m} ai={null} /> : <ReplyMenu messageId={m.id} />}
    />
  );
}

const NO_PGP: PgpPart = { signs: [], body: null };

/** "à Alice +2": the first recipient, the rest counted; everyone shows on hover, on focus and on click. */
export function Recipients({
  to,
  count,
  plain,
  people,
}: {
  to: string[];
  count: number;
  plain?: boolean;
  /** The same people with their addresses: each one then opens the copy / write menu. */
  people?: Person[];
}) {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = to;
  const who = people?.[0];
  return (
    <>
      {first && plain ? (
        // Inside the fold button: no nested control, the whole row folds.
        <span className={s.recipients} title={to.join(', ')}>
          <span className={s.recipientsTo}>{t.messages.to}</span>
          <span className={s.recipientsFirst}>{first}</span>
          {rest.length > 0 ? <span className={s.recipientsMore}>+{rest.length}</span> : null}
        </span>
      ) : people && who ? (
        <>
          <span className={s.recipientsTo}>{t.messages.to}</span>
          <AddressMenu email={who.email} label={who.label} className={s.recipientsFirst} data-recipient="" />
          {people.length > 1 ? (
            <DialogTrigger>
              <Pressable>
                <button
                  type="button"
                  className={`${s.recipients} ${s.recipientsMore}`}
                  title={to.join(', ')}
                  data-recipients
                >
                  +{people.length - 1}
                </button>
              </Pressable>
              <Popover placement="bottom start" className={pop.popover}>
                <Dialog aria-label={am.everyone} className={ad.dialog}>
                  <ul className={ad.list}>
                    {people.map((p, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the same address can be both To and Cc.
                      <li key={`${p.email}:${i}`}>
                        <AddressMenu email={p.email} label={p.label} data-recipient="">
                          {p.label === p.email ? p.email : `${p.label} <${p.email}>`}
                        </AddressMenu>
                      </li>
                    ))}
                  </ul>
                </Dialog>
              </Popover>
            </DialogTrigger>
          ) : null}
        </>
      ) : first ? (
        <TooltipTrigger delay={300} closeDelay={0} isOpen={open} onOpenChange={setOpen}>
          <Focusable>
            <button type="button" className={s.recipients} data-recipients onClick={() => setOpen((v) => !v)}>
              <span className={s.recipientsTo}>{t.messages.to}</span>
              <span className={s.recipientsFirst}>{first}</span>
              {rest.length > 0 ? <span className={s.recipientsMore}>+{rest.length}</span> : null}
            </button>
          </Focusable>
          <Tooltip
            placement="bottom start"
            offset={6}
            className={s.tooltip}
            UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
          >
            {to.join(', ')}
          </Tooltip>
        </TooltipTrigger>
      ) : null}
      {count > 1 ? <span className={s.recipientsCount}>{t.messages.count(count)}</span> : null}
    </>
  );
}

function BodySkeleton() {
  return (
    <div role="status" aria-label={t.loading} className={s.bodyState}>
      <Skeleton width="85%" />
      <Skeleton width="70%" />
      <Skeleton width="40%" />
    </div>
  );
}

type MessageProps = Props & {
  m: Shown;
  primary: boolean;
  count: number;
  onFold?: () => void;
  ai?: ReactNode;
  /** The open message's actions, in its own header. */
  toolbar?: ReactNode;
};

/** A message of the pane. One OpenPGP message loads the reader first (it shows a skeleton meanwhile). */
function MessageView(props: MessageProps) {
  const kind = useBody(props.m.id).data?.pgp ?? null;
  if (!kind) return <MessageContent {...props} pgp={NO_PGP} />;
  return (
    <Suspense fallback={<MessageContent {...props} pgp={{ signs: [], body: <BodySkeleton /> }} />}>
      <PgpHost id={props.m.id} kind={kind} from={props.m.from_email ?? null}>
        {(pgp) => <MessageContent {...props} pgp={pgp} />}
      </PgpHost>
    </Suspense>
  );
}

function MessageContent({
  m,
  primary,
  count,
  onFold,
  ai,
  toolbar,
  ownAddresses,
  now,
  pgp,
}: MessageProps & { pgp: PgpPart }) {
  const body = useBody(m.id);
  const reactions = useReactions(m.id);
  const prefs = usePreferences();
  const qc = useQueryClient();
  const accounts = useAccounts().data;
  const marks = accountMarks(accounts, prefs.data?.showAccountColors !== false);
  const [chosenTheme, setTheme] = useState<BodyTheme | null>(null);
  const [images, setImages] = useState(false);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [hovered, setHovered] = useState<LinkInfo | null>(null);
  const [askLink, setAskLink] = useState<LinkInfo | null>(null);
  const [askDownload, setAskDownload] = useState<DownloadAsk | null>(null);
  const loaded = body.data ?? null;
  const patchPrefs = usePatchPreferences();
  // The server keeps the choice for every device; this browser's copy only fills in until the preferences load.
  const kept = prefs.data?.readingTheme ?? readReadingTheme();
  const theme: BodyTheme = chosenTheme ?? kept ?? (loaded?.lightOnly ? 'light' : appBodyTheme());
  const setCardScheme = useContext(CardScheme);
  useEffect(() => {
    setCardScheme(theme);
    return () => setCardScheme(null);
  }, [theme, setCardScheme]);
  const from = senderLabel({ name: m.from_name, email: m.from_email }, ownAddresses);
  const people = recipientPeople([m.to_addresses, m.cc_addresses], ownAddresses);
  const to = people.map((p) => p.label);
  // The mailbox chip only when it tells something: not when the mail went to that very address.
  const own = accounts?.find((a) => a.id === m.account_id);
  const mark = accountMarkAddsInfo(
    marks?.get(m.account_id),
    [...(m.to_addresses ?? []), ...(m.cc_addresses ?? [])],
    own ? [own.email_address, ...own.aliases.map((al) => al.email)] : [],
  )
    ? marks?.get(m.account_id)
    : undefined;
  const meta =
    to.length > 0 || count > 1 ? <Recipients to={to} count={count} plain={!!onFold} people={people} /> : null;
  // An encrypted message lists its ciphertext as an attachment, a signed one its signature file: neither is a file.
  const attachments = (loaded?.attachments ?? []).filter(
    (a) =>
      !(loaded?.pgp === 'encrypted') &&
      !(loaded?.pgp === 'signed' && a.type.toLowerCase() === 'application/pgp-signature'),
  );
  const mode = remoteImagesMode(prefs.data as Record<string, unknown> | undefined);
  // Only `ask` offers to show them: with `never` the bar would offer what the setting refuses.
  const askImages = !!loaded?.hasBlockedRemoteImages && mode === 'ask' && !images;
  const sender = loaded?.senderEmail ?? m.from_email;
  const safe = useSenderSafety({
    fromName: m.from_name,
    fromEmail: m.from_email,
    body: loaded,
    ownAddresses,
  });
  const signs = [
    ...(loaded?.pgp ? safe.signs.filter((x) => x.key !== 'encrypted' && x.key !== 'signed') : safe.signs),
    ...pgp.signs,
  ];
  const scan = useAttachmentScan(m.id, attachments.length > 0);
  const scans = scansByPart(scan.data?.attachments);
  const risky = attachments
    .map((a) => ({ a, risk: attachmentRisk(a, scans.get(a.part)) }))
    .filter((x) => x.risk !== null)
    .map((x) => plainName(x.a.filename));
  const zipHref = buildPath(route('mail.getAttachmentsZip').path, { id: m.id });

  useShortcuts((shortcut) => {
    if (!(primary && shortcut === 'images' && askImages)) return false;
    setImages(true);
  });

  /** The sender's address joins the trusted senders (Réglages > Courrier), and this view shows the content. */
  const always = async (value: string) => {
    try {
      await api.call(route('auth.whitelistAdd'), { body: { type: 'address', value } });
      setImages(true);
      notify(t.images.allowed(value), 'info');
      void qc.invalidateQueries({ queryKey: ['auth.getPreferences'] });
      void qc.invalidateQueries({ queryKey: ['mail.getBody'] });
    } catch {
      notify(t.images.allowError);
    }
  };

  const askRisky = (f: { filename: string; part: string; risk: Risk | null }) => {
    if (!f.risk) return;
    setAskDownload({
      kind: 'file',
      filename: f.filename,
      name: plainName(f.filename),
      risk: f.risk,
      href: attachmentUrl(m.id, f.part),
    });
  };

  let content: ReactNode;
  if (body.isError) {
    content = (
      <div className={s.bodyState}>
        <p role="alert" className={s.error}>
          {t.messages.bodyError}
        </p>
        <Button onPress={() => void body.refetch()}>{t.retry}</Button>
      </div>
    );
  } else if (!loaded && !(chosenTheme ?? kept) && appBodyTheme() === 'dark') {
    // Under a dark app nobody chose otherwise for, the theme depends on the mail: its page cannot be asked for yet.
    content = <BodySkeleton />;
  } else if (pgp.body) {
    content = pgp.body;
  } else {
    // Asked for along with what is known about the body, not after it, and held until that has come.
    // The body sits straight on the card: the card takes the mail's theme (Card), nothing is nested in it.
    content = (
      <BodyFrame
        key={`${m.id}:${theme}:${images}`}
        id={m.id}
        theme={theme}
        remoteImages={images}
        placeholder={<BodySkeleton />}
        held={!loaded}
        onLinkHover={setHovered}
        onLinkOpen={(link) => (link.reasons.length > 0 ? setAskLink(link) : openLink(link))}
      />
    );
  }

  const replyTo = (() => {
    const list = (m as { reply_to?: { email: string }[] | null }).reply_to;
    const address = list?.find((a) => a.email)?.email;
    return address && address.toLowerCase() !== (m.from_email ?? '').toLowerCase() ? address : null;
  })();

  const address = m.from_email && from !== m.from_email ? m.from_email : null;
  // The address beside the name, unless the user turned it off: then the name alone, the address one hover (or
  // focus) away. Inside the fold button it is a title, since a focusable child of a button would nest two controls.
  const showAddress = prefs.data?.showSenderAddress !== false;
  const nameLabel = !address ? (
    m.from_email && !onFold ? (
      <AddressMenu email={m.from_email} label={from} data-sender-name="" />
    ) : (
      from
    )
  ) : showAddress ? (
    <>
      {onFold ? from : <AddressMenu email={address} label={from} data-sender-name="" />}
      <span className={s.senderAddress} data-sender-address title={address}>
        {address}
      </span>
    </>
  ) : onFold ? (
    <span title={address}>{from}</span>
  ) : (
    <AddressMenu email={address} label={from} data-sender-name="" />
  );
  const tools = (
    <>
      <IconButton
        aria-label={t.messages.theme}
        aria-pressed={theme === 'light'}
        isDisabled={!loaded}
        icon={<IconContrast />}
        onPress={() => {
          const next = theme === 'light' ? 'dark' : 'light';
          saveReadingTheme(next);
          patchPrefs.mutate({ readingTheme: next });
          setTheme(next);
        }}
      />
      <ReactionPicker send={reactions.send} />
    </>
  );

  const senderRow = (
    <>
      <div className={s.who} data-sender-row>
        <span className={s.name}>
          {nameLabel}
          {replyTo ? (
            <span className={s.address} data-reply-to>
              {' '}
              {t.messages.replyTo(replyTo)}
            </span>
          ) : null}
          <ExternalTag fromEmail={m.from_email} ownAddresses={ownAddresses} />
          {onFold ? null : <SenderSigns signs={signs} authentication={safe.authentication} />}
        </span>
        <span className={s.metaLine}>
          {meta ? <span className={s.meta}>{meta}</span> : null}
          {mark ? <AccountTag account={mark} /> : null}
          {/* Inside the fold button a link would nest two controls: the files are under the header anyway. */}
          {onFold ? null : <AttachmentJump messageId={m.id} count={attachments.length} />}
          {onFold ? null : <TrackersBlocked body={loaded} />}
          <HandledMark kind={handledOf(m)} />
          <time className={s.date} dateTime={m.date ?? undefined} title={fullDate(m.date)}>
            {readingDate(m.date, now)}
          </time>
          {onFold ? null : <span className={s.tools}>{tools}</span>}
        </span>
      </div>
    </>
  );

  return (
    <>
      <div className={s.sender}>
        {onFold ? (
          <>
            <button
              type="button"
              className={s.foldButton}
              aria-expanded
              onClick={() => {
                // A selection made in the header (to copy an address) is not a click to fold.
                if (window.getSelection()?.toString()) return;
                onFold();
              }}
            >
              {senderRow}
            </button>
            <SenderSigns signs={signs} authentication={safe.authentication} />
          </>
        ) : (
          senderRow
        )}
        {onFold ? tools : null}
        {toolbar ? <div className={s.actions}>{toolbar}</div> : null}
      </div>
      <SenderNotice notice={safe.notice} />
      <ReadReceipt messageId={m.id} />
      {/* Under the header, above the body: the files are the first thing a reader looks for. */}
      {attachments.length > 0 ? (
        <Suspense fallback={null}>
          <AttachmentBlock
            messageId={m.id}
            files={attachments.map((a) => ({
              ...a,
              risk: attachmentRisk(a, scans.get(a.part)),
              badge: (className: string) => <ScanBadge scan={scans.get(a.part)} className={className} />,
            }))}
            zipHref={zipHref}
            owner={onFold ? `${from}, ${readingDate(m.date, now)}` : undefined}
            analysis={
              scan.data
                ? { label: scanText.label, info: scanText.scanInfo, infoLabel: scanText.infoButton }
                : null
            }
            onPreview={setPreview}
            onRisky={askRisky}
            onRiskyZip={
              risky.length > 0 ? () => setAskDownload({ kind: 'zip', names: risky, href: zipHref }) : null
            }
          />
        </Suspense>
      ) : null}
      {askImages ? (
        <section className={s.images} aria-label={t.images.region}>
          <span className={s.imagesText}>
            <IconShieldCheck />
            {t.images.blocked}
          </span>
          <span className={s.imagesActions}>
            <Button className={s.imagesAction} onPress={() => setImages(true)}>
              {t.images.show}
            </Button>
            {sender ? (
              <button type="button" className={s.imagesQuiet} onClick={() => void always(sender)}>
                {t.images.always}
              </button>
            ) : null}
          </span>
        </section>
      ) : null}
      {ai}
      <Suspense fallback={null}>
        <InvitationCard messageId={m.id} />
      </Suspense>
      {content}
      <ReactionList state={reactions} own={ownAddresses} />
      <AttachmentPreview messageId={m.id} attachment={preview} onClose={() => setPreview(null)} />
      <LinkStatus link={hovered} />
      <LinkDialog
        link={askLink}
        onCancel={() => setAskLink(null)}
        onOpen={(link) => {
          setAskLink(null);
          openLink(link);
        }}
      />
      <DownloadDialog
        ask={askDownload}
        onCancel={() => setAskDownload(null)}
        onConfirm={(ask) => {
          setAskDownload(null);
          saveFile(ask.href, ask.kind === 'file' ? ask.name : '');
        }}
      />
    </>
  );
}
