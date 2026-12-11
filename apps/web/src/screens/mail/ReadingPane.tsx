// The reading pane of docs/design/Main.dc.html: the open message, then the rest of its thread folded, the
// toolbar's actions, the remote images bar, attachment previews and the original headers.
import { ApiError, buildPath, route } from '@plimail/client';
import {
  Button,
  EmptyState,
  IconArchive,
  IconButton,
  IconChevronDown,
  IconDownload,
  IconMail,
  IconTrash,
  Skeleton,
} from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Focusable,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { AccountTag, accountMarks } from '../../accounts/AccountDot.tsx';
import { api, useAccounts } from '../../app/api.ts';
import { IcsAttachmentButton, InvitationCard, load, PgpHost, ReadAssistantHost } from '../../app/lazy.ts';
import type { PgpPart } from '../../pgp/PgpReader.tsx';
import { useReactions } from '../../reactions/queries.ts';
import { ReactionList, ReactionPicker } from '../../reactions/Reactions.tsx';
import { Marked } from '../../search/Highlight.tsx';
import { type NotifyMenuKey, useNotifyMenu } from '../../settings/notifications/useNotifyMenu.ts';
import { usePatchPreferences } from '../../settings/prefs.ts';
import { t } from '../../strings.ts';
import { usePublishDockMail } from '../ai/dock.ts';
import { isIcsAttachment } from '../calendar/isIcs.ts';
import { textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import { AttachmentPreview } from './AttachmentPreviewLazy.tsx';
import { AttachmentTile } from './AttachmentTile.tsx';
import { type ExtraKey, extraItems, printItems, useExtra, useIsJunk } from './actions/ExtraHost.tsx';
import { MenuIcon } from './actions/MenuIcon.tsx';
import { targetOf } from './actions/target.ts';
import { type Attachment, attachmentUrl, inlineUrl, previewKind } from './attachmentFiles.ts';
import { useAutoRead } from './autoRead.ts';
import { BodyFrame, type BodyTheme, openLink } from './BodyFrame.tsx';
import type { Detail, ThreadMsg } from './cache.ts';
import { ConfirmDialog } from './Dialogs.tsx';
import { FindBar } from './FindBar.tsx';
import {
  fileSize,
  fullDate,
  initial,
  readingDate,
  recipientList,
  senderLabel,
  threadTime,
} from './format.ts';
import { IconContrast, IconMore, IconReply } from './icons.tsx';
import type { Entry } from './items.ts';
import { useShortcuts } from './keyboard.ts';
import { LabelChips } from './labels/LabelChips.tsx';
import { useLabels } from './labels/labels.ts';
import { MovePopover } from './MoveMenu.tsx';
import { notify } from './Notices.tsx';
import { OriginalDialog } from './Original.tsx';
import p from './Popover.module.css';
import {
  type MailActions,
  remoteImagesMode,
  requireNetwork,
  SNOOZED,
  useBody,
  useMessage,
  usePreferences,
  useThread,
} from './queries.ts';
import s from './ReadingPane.module.css';
import { ReadReceipt } from './Receipt.tsx';
import { appBodyTheme, readReadingTheme, saveReadingTheme } from './readingTheme.ts';
import { attachmentRisk, plainName, saveFile } from './safety/attachments.ts';
import { IconAlert, IconShieldCheck } from './safety/icons.tsx';
import type { LinkInfo } from './safety/links.ts';
import safety from './safety/Safety.module.css';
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
import { ScanBadge } from './safety/ScanBadge.tsx';
import { scansByPart, useAttachmentScan } from './safety/scan.ts';
import { SnoozePopover } from './snooze.tsx';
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
  ownAddresses: ReadonlySet<string>;
  now: Date;
  actions: MailActions;
  onArchive: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
  onMove: (entry: Entry, path: string, label: string) => void;
  /** The message leaves the list (snoozed or woken): the screen moves the cursor and closes the pane. */
  onLeave: (entry: Entry) => void;
};

/** What a message of the pane shows: the open one (`mail.getMessage`) or another of its thread. */
type Shown = Pick<
  Detail,
  | 'id'
  | 'subject'
  | 'from_name'
  | 'from_email'
  | 'to_addresses'
  | 'cc_addresses'
  | 'date'
  | 'snippet'
  | 'is_read'
  | 'is_starred'
  | 'account_id'
  | 'account_email'
  | 'folder'
  | 'labels'
>;

export function entryOfDetail(d: Shown): Entry {
  return {
    id: d.id,
    accountId: d.account_id,
    folder: d.folder,
    isRead: d.is_read,
    isStarred: d.is_starred,
    labels: d.labels,
  };
}

/**
 * The open mail tells the pane which theme it is read in: the whole pane (header, margins, body) then takes that
 * theme's tokens, so a light mail is light all over and a dark one is exactly the app's own dark.
 */
const SchemeSetter = createContext<(theme: BodyTheme | null) => void>(() => {});

export function ReadingPane(props: Props) {
  const { id } = props;
  const pane = useRef<HTMLElement>(null);
  const [scheme, setScheme] = useState<BodyTheme | null>(null);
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
  usePublishDockMail(detail ? { id: detail.id, subject: detail.subject } : null);
  // The assistant is a chunk of its own: asked for as soon as a message is, so that it is there before the message.
  useEffect(() => {
    if (id) void load(ReadAssistantHost);
  }, [id]);

  // Opening a message marks it read as the user's setting says (Réglages > Général).
  const { actions } = props;
  useAutoRead(detail, (_id, read) => {
    if (detail) actions.setRead([entryOfDetail(detail)], read);
  });

  return (
    <section ref={pane} className={s.pane} data-scheme={scheme ?? undefined} aria-label={t.messages.reading}>
      <SchemeSetter value={setScheme}>
        {find && id ? (
          <FindBar pane={pane.current} focusKey={find.key} onClose={() => setFind(null)} />
        ) : null}
        {!id ? (
          <div className={s.empty}>
            <EmptyState
              level={2}
              icon={<IconMail />}
              title={t.messages.noSelection}
              description={t.messages.noSelectionHint}
            />
          </div>
        ) : message.isError && !detail ? (
          <div className={s.empty}>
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
      </SchemeSetter>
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

type MenuKey = 'toggleRead' | 'snooze' | 'unsnooze' | 'move' | 'original' | 'unsubscribe' | NotifyMenuKey;

const MENU_KEYS: readonly string[] = [
  'toggleRead',
  'snooze',
  'unsnooze',
  'move',
  'original',
  'unsubscribe',
  'notifyThread',
  'notifyVip',
];
const isMenuKey = (key: unknown): key is MenuKey => MENU_KEYS.includes(String(key));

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
}: Props & { detail: Detail; ai: ReactNode }) {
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
                messageId: detail.id,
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
      {ai}
      <IconButton aria-label={m.archive} icon={<IconArchive />} onPress={() => onArchive(entry)} />
      <IconButton aria-label={m.delete} icon={<IconTrash />} onPress={() => onDelete(entry)} />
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
        currentFolders={[detail.folder]}
        triggerRef={anchor}
        isOpen={popover === 'move'}
        onOpenChange={(open) => setPopover(open ? 'move' : null)}
        onMove={(target) => onMove(entry, target.path, target.label)}
      />
      <OriginalDialog id={detail.id} open={showOriginal} onClose={() => setShowOriginal(false)} />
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

/** The open message, then the other messages of its thread, newest first, folded until opened. */
function Conversation(props: Props & { detail: Detail; ai: ReactNode; aiMenu: ReactNode }) {
  const { detail, ai, aiMenu, threadId, unified } = props;
  const thread = useThread(threadId, unified);
  const hidden = useHiddenIds();
  const others = (thread.data?.messages ?? [])
    .filter((m) => m.id !== detail.id && !hidden.has(m.id) && (unified || m.account_id === detail.account_id))
    .reverse();
  return (
    <article className={`${s.article} ${s.swapIn}`}>
      <h2 className={s.subject}>
        <Marked text={detail.subject?.trim() || t.messages.noSubject} />
      </h2>
      {detail.labels && detail.labels.length > 0 ? (
        <div className={s.labels}>
          <LabelChips ids={detail.labels} max={20} large />
        </div>
      ) : null}
      <MessageView
        {...props}
        m={detail}
        primary
        count={props.threadCount}
        ai={ai}
        toolbar={<Toolbar key={detail.id} {...props} detail={detail} ai={aiMenu} />}
      />
      {others.length > 0 ? (
        <section aria-label={t.thread.others} className={s.others}>
          {others.map((m) => (
            <FoldedMessage key={m.id} m={m} {...props} />
          ))}
        </section>
      ) : null}
    </article>
  );
}

function FoldedMessage(props: Props & { m: ThreadMsg }) {
  const { m, ownAddresses, now, actions } = props;
  const [open, setOpen] = useState(false);
  const from = senderLabel({ name: m.from_name, email: m.from_email }, ownAddresses);
  if (open) {
    return (
      <div className={s.unfolded}>
        <MessageView {...props} m={m} primary={false} count={1} onFold={() => setOpen(false)} />
      </div>
    );
  }
  return (
    <button
      type="button"
      className={s.folded}
      aria-expanded={false}
      data-unread={!m.is_read || undefined}
      onClick={() => {
        setOpen(true);
        if (!m.is_read) actions.setRead([entryOfDetail(m)], true);
      }}
    >
      <span aria-hidden="true" className={s.foldedAvatar}>
        {initial(from)}
      </span>
      <span className={s.foldedFrom}>{from}</span>
      <span className={s.foldedSnippet}>{m.snippet ?? ''}</span>
      <time className={s.foldedDate} dateTime={m.date ?? undefined} title={fullDate(m.date)}>
        {threadTime(m.date, now)}
      </time>
    </button>
  );
}

const NO_PGP: PgpPart = { signs: [], body: null };

/** "à Alice +2": the first recipient, the rest counted; everyone shows on hover, on focus and on click. */
export function Recipients({ to, count, plain }: { to: string[]; count: number; plain?: boolean }) {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = to;
  return (
    <>
      {first && plain ? (
        // Inside the fold button: no nested control, the whole row folds.
        <span className={s.recipients} title={to.join(', ')}>
          <span className={s.recipientsTo}>{t.messages.to}</span>
          <span className={s.recipientsFirst}>{first}</span>
          {rest.length > 0 ? <span className={s.recipientsMore}>+{rest.length}</span> : null}
        </span>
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
  const mark = accountMarks(useAccounts().data, prefs.data?.showAccountColors !== false)?.get(m.account_id);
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
  const setScheme = useContext(SchemeSetter);
  useEffect(() => {
    if (!primary) return;
    setScheme(theme);
    return () => setScheme(null);
  }, [primary, theme, setScheme]);
  const from = senderLabel({ name: m.from_name, email: m.from_email }, ownAddresses);
  const to = recipientList([m.to_addresses, m.cc_addresses], ownAddresses);
  const meta = to.length > 0 || count > 1 ? <Recipients to={to} count={count} plain={!!onFold} /> : null;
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

  /** The sender's address joins the trusted senders (Réglages > Général), and this view shows the content. */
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
  } else if (!loaded) {
    content = <BodySkeleton />;
  } else if (pgp.body) {
    content = pgp.body;
  } else {
    content = (
      <BodyFrame
        key={`${m.id}:${theme}:${images}`}
        id={m.id}
        theme={theme}
        remoteImages={images}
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
    from
  ) : showAddress ? (
    <>
      {from}
      <span className={s.senderAddress} data-sender-address title={address}>
        {address}
      </span>
    </>
  ) : onFold ? (
    <span title={address}>{from}</span>
  ) : (
    <TooltipTrigger delay={300} closeDelay={0}>
      <Focusable>
        <span className={s.nameTip} data-sender-name>
          {from}
        </span>
      </Focusable>
      <Tooltip
        placement="bottom start"
        offset={6}
        className={s.tooltip}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <span data-sender-address>{address}</span>
      </Tooltip>
    </TooltipTrigger>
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
      <div aria-hidden="true" className={s.avatar}>
        {initial(from)}
      </div>
      <div className={s.who}>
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
            <button type="button" className={s.foldButton} aria-expanded onClick={onFold}>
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
      {attachments.length > 0 ? (
        <ul className={s.attachments} aria-label={t.messages.attachments}>
          {attachments.map((a) => {
            const risk = attachmentRisk(a, scans.get(a.part));
            const badge = <ScanBadge scan={scans.get(a.part)} />;
            if (risk) {
              // A button, not a link: no middle click or "save link as" around the question.
              const name = plainName(a.filename);
              const href = attachmentUrl(m.id, a.part);
              return (
                <li key={a.part} className={s.attachment} style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className={`${s.chip} ${safety.riskyChip}`}
                    data-risk={risk.level}
                    aria-haspopup="dialog"
                    onClick={() => setAskDownload({ kind: 'file', filename: a.filename, name, risk, href })}
                  >
                    <AttachmentTile filename={name} type={a.type} />
                    <span className={s.chipText}>
                      <span className={s.chipName}>{name}</span>
                      {a.size > 0 ? <span className={s.size}>{fileSize(a.size)}</span> : null}
                    </span>
                    <IconAlert />
                    <span className={safety.srOnly}>{t.safety.risky}</span>
                  </button>
                  {badge}
                </li>
              );
            }
            const kind = previewKind(a);
            return (
              <li key={a.part} className={s.attachment} style={{ position: 'relative' }}>
                <a
                  className={s.chip}
                  href={attachmentUrl(m.id, a.part)}
                  download={a.filename}
                  aria-haspopup={kind ? 'dialog' : undefined}
                  title={kind ? t.preview.open : undefined}
                  onClick={(e: MouseEvent) => {
                    if (!kind || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    setPreview(a);
                  }}
                >
                  <AttachmentTile
                    filename={a.filename}
                    type={a.type}
                    thumb={kind === 'image' ? inlineUrl(m.id, a.part) : null}
                  />
                  <span className={s.chipText}>
                    <span className={s.chipName}>{a.filename}</span>
                    {a.size > 0 ? <span className={s.size}>{fileSize(a.size)}</span> : null}
                  </span>
                </a>
                {badge}
                {isIcsAttachment(a) && (
                  <Suspense fallback={null}>
                    <IcsAttachmentButton
                      messageId={m.id}
                      filename={a.filename}
                      href={attachmentUrl(m.id, a.part)}
                    />
                  </Suspense>
                )}
              </li>
            );
          })}
          <li className={s.attachment}>
            {risky.length > 0 ? (
              <button
                type="button"
                className={`${s.downloadAll} ${safety.riskyChip}`}
                style={{ background: 'transparent' }}
                aria-haspopup="dialog"
                aria-label={t.messages.downloadAll}
                onClick={() => setAskDownload({ kind: 'zip', names: risky, href: zipHref })}
              >
                <IconDownload size="sm" />
              </button>
            ) : (
              <a className={s.downloadAll} href={zipHref} download aria-label={t.messages.downloadAll}>
                <IconDownload size="sm" />
              </a>
            )}
          </li>
        </ul>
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
