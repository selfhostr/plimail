import {
  Badge,
  Button,
  cx,
  EmptyState,
  IconArchive,
  IconChevronDown,
  IconCompose,
  IconDrafts,
  IconFolder,
  IconInbox,
  IconSent,
  IconSpam,
  IconTrash,
  NavItem,
  Skeleton,
} from '@plimail/ui';
import { useParams, useRouterState } from '@tanstack/react-router';
import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Button as AriaButton, Link } from 'react-aria-components';
import { AccountDot } from '../accounts/AccountDot.tsx';
import acc from '../accounts/Accounts.module.css';
import { setAccountOpen, useAccountOpen } from '../accounts/collapsed.ts';
import { moveId, sortAccounts } from '../accounts/order.ts';
import { accountColor, safeColor } from '../accounts/palette.ts';
import { m } from '../accounts/strings.ts';
import {
  type AccountUnread,
  accountUnread,
  totalUnread,
  unreadSpoken,
  unreadText,
} from '../accounts/unread.ts';
import { useReorderAccounts } from '../accounts/useOrder.ts';
import { type Account, type Folder, useAccounts, useFolders, useUnreadCounts } from '../app/api.ts';
import { NewButton } from '../screens/compose/NewButton.tsx';
import { openCompose } from '../screens/compose/store.ts';
import { DRAG_TYPE as MESSAGES_DRAG, setFolderDragImage } from '../screens/mail/dnd.ts';
import { AccountRow, FolderNavItem, MailViewsNav, useFolderActions } from '../screens/mail/FolderNav.tsx';
import { splitKey, useFavoriteFolders } from '../screens/mail/favoriteFolders.ts';
import {
  draggedFolder,
  dropCheck,
  endFolderDrag,
  FOLDER_DRAG,
  isFixed,
  type MoveTarget,
  startFolderDrag,
  subfolderCount,
  useDraggedFolder,
} from '../screens/mail/folderMove.ts';
import { useHiddenFolders } from '../screens/mail/hiddenFolders.ts';
import { LabelsNav } from '../screens/mail/labels/LabelsNav.tsx';
import { SmartFolders } from '../search/SmartFolders.tsx';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import type { AccountHealth } from '../syncstatus/health.ts';
import { HealthTooltip, SyncDot } from '../syncstatus/SyncDot.tsx';
import { useAccountHealths } from '../syncstatus/useHealth.ts';
import { useCollapsedFolders } from './collapsed.ts';
import {
  ancestorsOf,
  type FolderRole,
  folderCount,
  folderCountUnconfirmed,
  folderLabel,
  folderRole,
  folderTree,
} from './folders.ts';
import s from './Shell.module.css';

const roleIcon: Record<FolderRole, ReactNode> = {
  inbox: <IconInbox />,
  sent: <IconSent />,
  drafts: <IconDrafts />,
  archive: <IconArchive />,
  junk: <IconSpam />,
  trash: <IconTrash />,
  other: <IconFolder />,
};

const DRAG_TYPE = 'application/x-plimail-account';

/** The first two letters of an account's name. */
export function initials(name: string): string {
  return [...name.trim()].slice(0, 2).join('').toUpperCase() || '?';
}

/** Black or white, whichever has the higher WCAG contrast on the account's colour. */
export function onColor(color: string): string {
  const hex = safeColor(color).replace('#', '');
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex.slice(0, 6);
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contrast with black (#07080a, luminance 0.0024) against white (1).
  return (luminance + 0.05) / 0.0524 > 1.05 / (luminance + 0.05) ? '#07080a' : '#ffffff';
}

export function folderHref(accountId: string, path: string): string {
  return `/mail/${encodeURIComponent(accountId)}/${encodeURIComponent(path)}`;
}

export function MailNav({ compact = false }: { compact?: boolean }) {
  const accounts = useAccounts();
  const unread = useUnreadCounts();
  const { health } = useAccountHealths();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const params = useParams({ strict: false }) as { account?: string; folder?: string };
  // Open by default: the first account, and the one whose folder is shown. A choice made is kept.
  const open = useAccountOpen();
  const isOpen = (a: Account, index: number) => open[a.id] ?? (index === 0 || params.account === a.id);
  const ordered = sortAccounts(accounts.data ?? []);
  const [announce, setAnnounce] = useState('');
  const reorder = useReorderAccounts(() => setAnnounce(m.reorder.error));
  const moveTo = (id: string, target: number, slot = false) => {
    const ids = ordered.map((a) => a.id);
    const from = ids.indexOf(id);
    if (from < 0) return;
    const to = slot && from < target ? target - 1 : target;
    const next = moveId(ids, from, to);
    if (next === ids || next.join() === ids.join()) return;
    reorder.mutate(next);
    const name = ordered[from]?.name ?? '';
    setAnnounce(m.reorder.moved(name, to + 1, ids.length));
  };
  const total = totalUnread(
    unread.data,
    ordered.map((a) => a.id),
  );

  return (
    <>
      {compact ? (
        <Button
          variant="primary"
          icon={<IconCompose />}
          className={s.primary}
          onPress={() => openCompose({ mode: 'new' })}
        >
          {t.compose}
        </Button>
      ) : (
        <NewButton />
      )}
      <nav aria-label={t.mailboxes} className={s.nav}>
        {!compact && (
          <NavItem
            href="/mail"
            icon={<IconInbox />}
            isActive={pathname === '/mail' || pathname === '/mail/'}
            count={total}
            countLabel={t.unread}
          >
            {t.allInboxes}
          </NavItem>
        )}
        <MailViewsNav />
        {!compact && (
          <FavoriteFolders accounts={ordered} activeAccount={params.account} activeFolder={params.folder} />
        )}
        <div className={s.spacer} />
        {compact ? (
          <CompactAccounts
            accounts={ordered}
            unread={unread.data}
            health={health}
            activeAccount={params.account}
            allActive={pathname === '/mail' || pathname === '/mail/'}
            total={total}
          />
        ) : accounts.isPending ? (
          <AccountsSkeleton />
        ) : accounts.isError ? (
          <LoadError message={t.accountsError} onRetry={() => void accounts.refetch()} />
        ) : accounts.data.length === 0 ? (
          <EmptyState level={2} title={t.noAccounts} description={t.noAccountsHint} />
        ) : (
          ordered.map((a, i) => (
            <AccountFolders
              key={a.id}
              account={a}
              unread={accountUnread(unread.data, a.id)}
              health={health[a.id]}
              isOpen={isOpen(a, i)}
              onToggle={() => setAccountOpen(a.id, !isOpen(a, i))}
              activeFolder={params.account === a.id ? params.folder : undefined}
              index={i}
              count={ordered.length}
              onMove={moveTo}
            />
          ))
        )}
        <p role="status" className="sr-only">
          {announce}
        </p>
        <LabelsNav />
        <SmartFolders />
      </nav>
    </>
  );
}

const FAVORITE_DRAG = 'application/x-plimail-favorite';
const FAVORITES_OPEN_KEY = 'plimail.nav.favorites';

function readFavoritesOpen(): boolean {
  try {
    return localStorage.getItem(FAVORITES_OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * "Favoris": the starred folders under "Toutes les boîtes", with their account, in the order the user set.
 * Folders are added by dragging one from an account tree onto the section (never a server move) or from the
 * folder's menu; dragging a favorite out of the section removes it. Empty, the section shows only as a drop
 * target while a folder is dragged.
 */
function FavoriteFolders(props: {
  accounts: Account[];
  activeAccount: string | undefined;
  activeFolder: string | undefined;
}) {
  const favorites = useFavoriteFolders();
  const dragged = useDraggedFolder();
  const [open, setOpenState] = useState(readFavoritesOpen);
  const [over, setOver] = useState<{ key: string; after: boolean } | null>(null);
  const [holding, setHolding] = useState(false);
  const section = useRef<HTMLElement>(null);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    try {
      localStorage.setItem(FAVORITES_OPEN_KEY, next ? '1' : '0');
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
  };
  const keys = favorites.list.filter((k) => {
    const sp = splitKey(k);
    return sp && props.accounts.some((a) => a.id === sp.accountId);
  });
  if (keys.length === 0 && !dragged) return null;
  const listId = 'favorites-list';
  return (
    <section
      ref={section}
      aria-label={t.folderActions.favorites}
      className={cx(s.favorites, holding && s.favHolding, keys.length === 0 && s.favEmpty)}
      data-favorites-drop
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(FOLDER_DRAG)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        if (!holding) setHolding(true);
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setHolding(false);
      }}
      onDrop={(e) => {
        setHolding(false);
        if (!e.dataTransfer.types.includes(FOLDER_DRAG)) return;
        // Starring is not a move: nothing reaches the server.
        e.preventDefault();
        e.stopPropagation();
        const d = draggedFolder();
        endFolderDrag();
        if (d) favorites.setFavorite(d.accountId, d.folder.path, true);
      }}
    >
      <button
        type="button"
        className={s.favoritesTitle}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
      >
        <IconChevronDown aria-hidden="true" className={cx(s.chevron, !open && s.chevronClosed)} />
        {t.folderActions.favorites}
      </button>
      {keys.length === 0 ? <p className={s.favHint}>{t.folderActions.favoritesDrop}</p> : null}
      <div id={listId} hidden={!open}>
        {keys.map((key, i) => {
          const sp = splitKey(key);
          const account = props.accounts.find((a) => a.id === sp?.accountId);
          if (!sp || !account) return null;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a mouse shortcut, Alt + arrows reorders from the keyboard
            <div
              key={key}
              draggable
              className={cx(over?.key === key && (over.after ? s.favAfter : s.favBefore))}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                e.preventDefault();
                favorites.move(key, e.key === 'ArrowUp' ? i - 1 : i + 1);
              }}
              onDragStart={(e) => {
                e.dataTransfer.setData(FAVORITE_DRAG, key);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={(e) => {
                // Let go outside the section: the folder leaves the favorites.
                const r = section.current?.getBoundingClientRect();
                if (!r || e.dataTransfer.dropEffect !== 'none') return;
                const inside =
                  e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
                if (!inside && (e.clientX !== 0 || e.clientY !== 0))
                  favorites.setFavorite(sp.accountId, sp.path, false);
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(FAVORITE_DRAG)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                const r = e.currentTarget.getBoundingClientRect();
                setOver({ key, after: e.clientY > r.top + r.height / 2 });
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                const from = e.dataTransfer.getData(FAVORITE_DRAG);
                const after = over?.after ?? false;
                setOver(null);
                if (!from) return;
                e.preventDefault();
                e.stopPropagation();
                const target = keys.indexOf(from);
                const slot = after ? i + 1 : i;
                favorites.move(from, target < slot ? slot - 1 : slot);
              }}
            >
              <FavoriteRow
                account={account}
                path={sp.path}
                active={props.activeAccount === account.id && props.activeFolder === sp.path}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function FavoriteRow(props: { account: Account; path: string; active: boolean }) {
  const folders = useFolders(props.account.id, true);
  const folder = folders.data?.find((f) => f.path === props.path);
  if (!folder || folder.no_select) return null;
  return (
    <FolderNavItem
      folder={folder}
      accountName={props.account.name}
      accountColor={accountColor(props.account)}
      href={folderHref(props.account.id, folder.path)}
      icon={roleIcon[folderRole(folder)]}
      count={folderCount(folder)}
      countLabel={t.unread}
      countUnconfirmed={folderCountUnconfirmed(folder)}
      isActive={props.active}
    />
  );
}

/** The folded column: one round chip per mailbox (two letters on the account's colour), straight to its inbox. */
function CompactAccounts(props: {
  accounts: Account[];
  unread: Parameters<typeof accountUnread>[0];
  health: Record<string, AccountHealth | undefined>;
  activeAccount: string | undefined;
  allActive: boolean;
  total: number | null;
}) {
  if (props.accounts.length === 0) return null;
  return (
    <div data-chips className={s.chips}>
      <Link
        href="/mail"
        aria-label={props.total ? `${t.allInboxes}, ${t.unread(props.total)}` : t.allInboxes}
        aria-current={props.allActive ? 'page' : undefined}
        data-chip
        className={cx(s.chip, s.chipAll, props.allActive && s.chipActive)}
      >
        <IconInbox aria-hidden="true" />
        {props.total ? <span aria-hidden="true" className={s.chipMark} /> : null}
      </Link>
      {props.accounts.map((a) => (
        <AccountChip
          key={a.id}
          account={a}
          unread={accountUnread(props.unread, a.id)}
          error={props.health[a.id]?.level === 'error'}
          active={props.activeAccount === a.id}
        />
      ))}
    </div>
  );
}

function AccountChip(props: { account: Account; unread: AccountUnread; error: boolean; active: boolean }) {
  const { account, unread, error, active } = props;
  const folders = useFolders(account.id, true);
  const inbox = folders.data?.find((f) => folderRole(f) === 'inbox')?.path ?? 'INBOX';
  const n = unread.state === 'unknown' ? 0 : unread.count;
  const label = n > 0 ? `${account.name}, ${unreadSpoken(unread)}` : account.name;
  return (
    <Link
      href={folderHref(account.id, inbox)}
      aria-current={active ? 'page' : undefined}
      data-chip
      className={cx(s.chip, active && s.chipActive)}
      style={{ background: accountColor(account), color: onColor(accountColor(account)) }}
    >
      {/* The name comes from the hidden text, not an aria-label: a label that omits the visible letters fails
          "label in name" for voice control. */}
      <span aria-hidden="true">{initials(account.name)}</span>
      <span className="sr-only">{label}</span>
      {error || n > 0 ? <span aria-hidden="true" className={cx(s.chipMark, error && s.chipError)} /> : null}
    </Link>
  );
}

function AccountFolders(props: {
  account: Account;
  unread: AccountUnread;
  health: AccountHealth | undefined;
  isOpen: boolean;
  onToggle: () => void;
  activeFolder: string | undefined;
  index: number;
  count: number;
  /** `slot`: `to` is a gap between rows (a drop), not the row's new index (a key). */
  onMove: (id: string, to: number, slot?: boolean) => void;
}) {
  const { account, unread, health, isOpen, onToggle, activeFolder, index, count, onMove } = props;
  const panelId = useId();
  const stateId = useId();
  const folders = useFolders(account.id, isOpen);
  const [drag, setDrag] = useState<'over-before' | 'over-after' | 'dragging' | null>(null);
  const badge = unreadText(unread);
  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onMove(account.id, e.key === 'ArrowUp' ? index - 1 : index + 1);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const after = drag === 'over-after';
    setDrag(null);
    const dragged = e.dataTransfer.getData(DRAG_TYPE);
    if (dragged === '') return;
    // The slot the row takes once lifted out: before this row, or after it.
    onMove(dragged, after ? index + 1 : index, true);
  };
  const button = (
    <AriaButton
      className={s.account}
      aria-expanded={isOpen}
      aria-controls={isOpen ? panelId : undefined}
      aria-describedby={health ? stateId : undefined}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      aria-description={count > 1 ? m.reorder.hint : undefined}
      onPress={onToggle}
      onKeyDown={onKey}
    >
      <IconChevronDown aria-hidden="true" className={cx(s.chevron, !isOpen && s.chevronClosed)} />
      <AccountDot color={accountColor(account)} />
      <span className={s.accountName}>{account.name}</span>
      {health?.level === 'error' && <SyncDot level="error" title={health.label} />}
      {badge ? (
        <Badge
          className={s.accountCount}
          label={unreadSpoken(unread)}
          unconfirmed={unread.state === 'stale' ? t.countUnconfirmed : undefined}
        >
          {badge}
        </Badge>
      ) : null}
    </AriaButton>
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the drag is a mouse shortcut, Alt + arrows does the same from the keyboard
    <div
      draggable
      data-account-row={account.id}
      className={cx(
        acc.group,
        drag === 'dragging' && acc.dragging,
        drag === 'over-before' && acc.dropBefore,
        drag === 'over-after' && acc.dropAfter,
      )}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, account.id);
        e.dataTransfer.effectAllowed = 'move';
        setDrag('dragging');
      }}
      onDragEnd={() => setDrag(null)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setDrag(e.clientY < r.top + r.height / 2 ? 'over-before' : 'over-after');
      }}
      onDragLeave={() => setDrag((d) => (d === 'dragging' ? d : null))}
      onDrop={onDrop}
    >
      <FolderDropZone accountId={account.id} target={null} label={account.name}>
        <AccountRow accountId={account.id} accountName={account.name}>
          {health ? (
            <>
              <HealthTooltip health={health}>{button}</HealthTooltip>
              <span id={stateId} className="sr-only">
                {health.label}
              </span>
            </>
          ) : (
            button
          )}
        </AccountRow>
      </FolderDropZone>
      {isOpen && (
        <div id={panelId} className={s.folders}>
          {folders.isPending ? (
            <Skeleton height={14} className={s.skeletonRow} />
          ) : folders.isError ? (
            <LoadError message={t.foldersError} onRetry={() => void folders.refetch()} />
          ) : (
            <FolderRows accountId={account.id} folders={folders.data} activeFolder={activeFolder} />
          )}
        </div>
      )}
    </div>
  );
}

function FolderRows(props: { accountId: string; folders: Folder[]; activeFolder: string | undefined }) {
  const { accountId, folders, activeFolder } = props;
  const { collapsed, toggle } = useCollapsedFolders();
  const key = (path: string) => `${accountId}:${path}`;
  const paths = (set: Set<string>) =>
    new Set([...set].filter((k) => k.startsWith(`${accountId}:`)).map((k) => k.slice(accountId.length + 1)));
  // The folder being read is never hidden under a folded parent.
  const open = ancestorsOf(activeFolder, folders);
  const hiding = useHiddenFolders();
  const [showHidden, setShowHidden] = useState(false);
  // A hidden folder stays while it is the one being read, so the page never points at nothing.
  const isHiddenRow = (f: Folder) =>
    hiding.isHidden(accountId, f.path) && f.path !== activeFolder && folderRole(f) !== 'inbox';
  const hiddenFolders = folders.filter((f) => !f.no_select && isHiddenRow(f));
  const rows = folderTree(
    folders.filter((f) => !isHiddenRow(f)),
    paths(collapsed),
    open,
  );
  // Without any sub-folder the column is laid out as before: no room kept for a chevron.
  const anyFold = rows.some((r) => r.expandable);
  const treeRows = rows.map(({ folder: f, depth, expandable }) => {
    const folded = expandable && collapsed.has(key(f.path)) && !open.has(f.path);
    return (
      <FolderDropZone
        key={f.id}
        accountId={accountId}
        target={f.path}
        label={folderLabel(f)}
        source={isFixed(f) ? undefined : { folder: f, list: folders }}
        onLinger={folded ? () => toggle(key(f.path)) : undefined}
        className={s.folderRow}
        style={{ paddingLeft: depth * 14 }}
        onKeyDown={
          expandable && !f.no_select
            ? (e) => {
                // → opens a folded folder, ← folds an open one, as in a tree (the one being read stays open).
                if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || open.has(f.path)) return;
                if (!(e.target instanceof HTMLElement) || e.target.closest('input, [role="menu"]')) return;
                if ((e.key === 'ArrowRight' && folded) || (e.key === 'ArrowLeft' && !folded)) {
                  e.preventDefault();
                  toggle(key(f.path));
                }
              }
            : undefined
        }
      >
        {expandable ? (
          <AriaButton
            className={s.fold}
            aria-expanded={!folded}
            aria-label={`${folded ? t.unfold : t.fold} ${folderLabel(f)}`}
            isDisabled={open.has(f.path)}
            onPress={() => toggle(key(f.path))}
          >
            <span aria-hidden="true">{folded ? '▸' : '▾'}</span>
          </AriaButton>
        ) : (
          anyFold && <span className={s.fold} aria-hidden="true" />
        )}
        {f.no_select ? (
          <AriaButton className={s.noselect} onPress={() => toggle(key(f.path))}>
            <IconFolder />
            <span className={s.noselectLabel}>{folderLabel(f)}</span>
          </AriaButton>
        ) : (
          <FolderNavItem
            folder={f}
            href={folderHref(accountId, f.path)}
            icon={roleIcon[folderRole(f)]}
            count={folderCount(f)}
            countLabel={t.unread}
            countUnconfirmed={folderCountUnconfirmed(f)}
            isActive={activeFolder === f.path}
            className={s.folderLink}
          />
        )}
      </FolderDropZone>
    );
  });
  return (
    <>
      {treeRows}
      {hiddenFolders.length > 0 && (
        <div className={s.hiddenGroup}>
          <AriaButton
            className={s.hiddenToggle}
            aria-expanded={showHidden}
            onPress={() => setShowHidden((v) => !v)}
          >
            <span aria-hidden="true" className={s.fold}>
              {showHidden ? '▾' : '▸'}
            </span>
            {t.folderActions.hiddenFolders(hiddenFolders.length)}
          </AriaButton>
          {showHidden &&
            hiddenFolders.map((f) => (
              <div key={f.id} className={s.folderRow}>
                <FolderNavItem
                  folder={f}
                  href={folderHref(accountId, f.path)}
                  icon={roleIcon[folderRole(f)]}
                  count={folderCount(f)}
                  countLabel={t.unread}
                  countUnconfirmed={folderCountUnconfirmed(f)}
                  isActive={false}
                  className={s.folderLink}
                />
              </div>
            ))}
        </div>
      )}
    </>
  );
}

/** How long a dragged folder or message hovers a folded folder before it opens. */
export const LINGER_OPEN_MS = 600;

/**
 * A place a dragged folder can be dropped: a folder row (the folder goes under it) or an account's header
 * (`target` null: the top of the account). While a folder is dragged, the places that would refuse it are
 * greyed and the one under the pointer is lit. A folder row is also what is dragged (`source`). Hovering a
 * folded folder for LINGER_OPEN_MS opens it (`onLinger`), for folders and messages alike.
 */
function FolderDropZone(props: {
  accountId: string;
  target: MoveTarget;
  label: string;
  source?: { folder: Folder; list: Folder[] } | undefined;
  onLinger?: (() => void) | undefined;
  className?: string;
  style?: CSSProperties;
  onKeyDown?: ((e: KeyboardEvent) => void) | undefined;
  children: ReactNode;
}) {
  const { accountId, target, label, source, onLinger } = props;
  const drag = useDraggedFolder();
  const actions = useFolderActions(accountId);
  const [over, setOver] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarm = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const check = dropCheck(drag, accountId, target);
  const isSource = !!drag && drag.accountId === accountId && drag.folder.path === source?.folder.path;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a mouse shortcut for the menu's "Déplacer vers…"
    <div
      className={cx(
        props.className,
        drag && check !== 'ok' && s.dropNo,
        over && s.dropOver,
        isSource && s.dragSource,
      )}
      style={props.style}
      data-folder-drop={target ?? ''}
      onKeyDown={props.onKeyDown}
      data-drop-refused={(drag && check !== 'ok') || undefined}
      draggable={source ? true : undefined}
      onDragStart={
        source
          ? (e) => {
              // Not the account row around it, which drags to reorder the accounts.
              e.stopPropagation();
              // The link's URL the browser put there would let the folder drop as a link (and show as one).
              e.dataTransfer.clearData();
              const subs = subfolderCount(source.list, source.folder);
              setFolderDragImage(e, label, subs > 0 ? t.folderActions.dragSubfolders(subs) : null);
              e.dataTransfer.setData(FOLDER_DRAG, source.folder.path);
              e.dataTransfer.setData('text/plain', label);
              e.dataTransfer.effectAllowed = 'move';
              startFolderDrag({ accountId, folder: source.folder, list: source.list });
            }
          : undefined
      }
      onDragEnd={
        source
          ? (e) => {
              e.stopPropagation();
              endFolderDrag();
            }
          : undefined
      }
      onDragOver={(e) => {
        const types = e.dataTransfer.types;
        const folderDrag = types.includes(FOLDER_DRAG);
        if (onLinger && !timer.current && (folderDrag || types.includes(MESSAGES_DRAG))) {
          timer.current = setTimeout(() => {
            timer.current = null;
            onLinger();
          }, LINGER_OPEN_MS);
        }
        if (!folderDrag) return;
        e.stopPropagation();
        if (dropCheck(draggedFolder(), accountId, target) !== 'ok') return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!over) setOver(true);
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        disarm();
        setOver(false);
      }}
      onDrop={(e) => {
        disarm();
        setOver(false);
        if (!e.dataTransfer.types.includes(FOLDER_DRAG)) return;
        e.preventDefault();
        e.stopPropagation();
        const d = draggedFolder();
        endFolderDrag();
        if (!d || dropCheck(d, accountId, target) !== 'ok') return;
        void actions.move(d.folder, target, `« ${label} »`, d.list);
      }}
    >
      {props.children}
    </div>
  );
}

function AccountsSkeleton() {
  return (
    <div role="status" aria-label={t.loading}>
      {[0, 1, 2].map((i) => (
        <div key={i} className={s.skeletonRow}>
          <Skeleton width={i === 1 ? 90 : 120} />
        </div>
      ))}
    </div>
  );
}
