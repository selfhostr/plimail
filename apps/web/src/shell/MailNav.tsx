import {
  Badge,
  Button,
  cx,
  EmptyState,
  IconArchive,
  IconChevronDown,
  IconDrafts,
  IconFolder,
  IconInbox,
  IconPlus,
  IconSent,
  IconSpam,
  IconTrash,
  NavItem,
  Skeleton,
} from '@plimail/ui';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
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
import { type Account, type Folder, useAccounts, useFolders, useMe, useUnreadCounts } from '../app/api.ts';
import { welcomeAside } from '../onboarding/welcome.ts';
import { NewButton } from '../screens/compose/NewButton.tsx';
import { openCompose } from '../screens/compose/store.ts';
import { DRAG_TYPE as MESSAGES_DRAG, setFolderDragImage } from '../screens/mail/dnd.ts';
import {
  AccountRow,
  FolderNavItem,
  keepFocus,
  MailViewsNav,
  type Reorder,
  useFolderActions,
} from '../screens/mail/FolderNav.tsx';
import { splitKey, useFavoriteFolders } from '../screens/mail/favoriteFolders.ts';
import {
  draggedFolder,
  dropCheck,
  endFolderDrag,
  FOLDER_DRAG,
  type MoveTarget,
  startFolderDrag,
  subfolderCount,
  useDraggedFolder,
} from '../screens/mail/folderMove.ts';
import { slotIndex, useFolderOrder } from '../screens/mail/folderOrder.ts';
import { hiddenKey, useHiddenFolders } from '../screens/mail/hiddenFolders.ts';
import { IconPromotions } from '../screens/mail/icons.tsx';
import { LabelsNav } from '../screens/mail/labels/LabelsNav.tsx';
import { SmartFolders } from '../search/SmartFolders.tsx';
import { usePreferencesQuery } from '../settings/prefs.ts';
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
  isPromotionsFolder,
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

function folderIcon(folder: Folder): ReactNode {
  return isPromotionsFolder(folder) ? <IconPromotions /> : roleIcon[folderRole(folder)];
}

const DRAG_TYPE = 'application/x-plimail-account';

/** The arrows of the column are 16 px; an account's is drawn a little thicker than a folder's (user's wish). */
const ACCOUNT_ARROW_STROKE = 2.4;
const FOLDER_ARROW_STROKE = 1.6;

/** A subfolder steps in by 28 px a level (its icon under its parent's name), 12 px beyond the third. */
export function indentOf(depth: number): number {
  return Math.min(depth, 3) * 28 + Math.max(0, depth - 3) * 12;
}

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
  const userId = useMe().data?.user.id;
  const unread = useUnreadCounts();
  const { health } = useAccountHealths();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const searchStr = useRouterState({ select: (st) => st.location.searchStr });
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
  // Réglages › « Afficher la couleur des comptes dans la barre latérale »: the lists keep theirs either way.
  const prefs = usePreferencesQuery().data;
  const showColor = prefs?.sidebarAccountColors !== false;
  // Réglages › « Afficher « Toutes les boîtes » »: off hides the entry, and the unified view with it.
  const showAll = prefs?.showAllInboxes !== false;
  const navigate = useNavigate();
  const unifiedHere = (pathname === '/mail' || pathname === '/mail/') && !searchStr.includes('messageId=');
  const firstAccount = ordered[0]?.id;
  useEffect(() => {
    if (showAll || !prefs || !firstAccount || !unifiedHere) return;
    void navigate({ to: folderHref(firstAccount, 'INBOX') as never, replace: true });
  }, [showAll, prefs, firstAccount, unifiedHere, navigate]);

  return (
    <>
      {compact ? (
        <Button
          variant="primary"
          icon={<IconPlus />}
          className={s.primary}
          onPress={() => openCompose({ mode: 'new' })}
        >
          {t.compose}
        </Button>
      ) : (
        <NewButton />
      )}
      <nav aria-label={t.mailboxes} className={s.nav}>
        {!compact && showAll && (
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
          <FavoriteFolders
            accounts={ordered}
            activeAccount={params.account}
            activeFolder={params.folder}
            showColor={showColor}
          />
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
            showColor={showColor}
            showAll={showAll}
          />
        ) : accounts.isPending ? (
          <AccountsSkeleton />
        ) : accounts.isError ? (
          <LoadError message={t.accountsError} onRetry={() => void accounts.refetch()} />
        ) : accounts.data.length === 0 ? (
          <EmptyState
            level={2}
            title={t.noAccounts}
            description={t.noAccountsHint}
            // Before that, the inbox opens on the welcome itself (onboarding/FirstRun.tsx).
            action={
              welcomeAside(userId) ? (
                <Button
                  onPress={() => void navigate({ to: '/settings/$section', params: { section: 'accounts' } })}
                >
                  {t.onboarding.welcome.start}
                </Button>
              ) : undefined
            }
          />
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
              showColor={showColor}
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
 * Folders are added by dragging one from an account tree onto the section, at the place the line shows (never a
 * server move), or from the folder's menu; dragging a favorite out of the section removes it. The rows reorder by
 * dragging, or with "Monter" / "Descendre" in their menu and Alt + arrow up or down. Empty, the section shows only as a drop
 * target while a folder is dragged.
 */
function FavoriteFolders(props: {
  accounts: Account[];
  activeAccount: string | undefined;
  activeFolder: string | undefined;
  showColor: boolean;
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
        {t.folderActions.favorites}
        <IconChevronDown
          aria-hidden="true"
          width={16}
          height={16}
          strokeWidth={FOLDER_ARROW_STROKE}
          className={cx(s.chevron, s.chevronEnd, !open && s.chevronClosed)}
        />
      </button>
      {keys.length === 0 ? <p className={s.favHint}>{t.folderActions.favoritesDrop}</p> : null}
      <div id={listId} hidden={!open}>
        {keys.map((key, i) => {
          const sp = splitKey(key);
          const account = props.accounts.find((a) => a.id === sp?.accountId);
          if (!sp || !account) return null;
          const before = (e: DragEvent) => {
            const r = e.currentTarget.getBoundingClientRect();
            return e.clientY <= r.top + r.height / 2;
          };
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a mouse shortcut, the row's menu and Alt + arrows reorder from the keyboard
            <div
              key={key}
              draggable
              className={cx(over?.key === key && (over.after ? s.placeAfter : s.placeBefore))}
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
                const types = e.dataTransfer.types;
                if (types.includes(FAVORITE_DRAG)) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                } else if (!types.includes(FOLDER_DRAG)) return;
                // A folder from an account tree: the section's own handler takes the drop effect.
                setOver({ key, after: !before(e) });
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                setOver(null);
                // Into the gap the line showed: before this row, or before the next one.
                const at = before(e) ? key : (keys[i + 1] ?? null);
                const from = e.dataTransfer.getData(FAVORITE_DRAG);
                if (from) {
                  e.preventDefault();
                  e.stopPropagation();
                  favorites.place(from, at);
                  return;
                }
                // A folder dropped on a row goes in at that place; the section's handler then finds no drag left.
                const d = e.dataTransfer.types.includes(FOLDER_DRAG) ? draggedFolder() : null;
                if (!d) return;
                endFolderDrag();
                favorites.place(hiddenKey(d.accountId, d.folder.path), at);
              }}
            >
              <FavoriteRow
                account={account}
                path={sp.path}
                active={props.activeAccount === account.id && props.activeFolder === sp.path}
                showColor={props.showColor}
                reorder={{
                  up: i > 0 ? () => favorites.place(key, keys[i - 1] ?? null) : null,
                  down: i < keys.length - 1 ? () => favorites.place(key, keys[i + 2] ?? null) : null,
                }}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function FavoriteRow(props: {
  account: Account;
  path: string;
  active: boolean;
  showColor: boolean;
  reorder: Reorder;
}) {
  const folders = useFolders(props.account.id, true);
  const folder = folders.data?.find((f) => f.path === props.path);
  if (!folder || folder.no_select) return null;
  return (
    <FolderNavItem
      folder={folder}
      accountName={props.account.name}
      accountColor={props.showColor ? accountColor(props.account) : undefined}
      reorder={props.reorder}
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
  showColor: boolean;
  showAll: boolean;
}) {
  if (props.accounts.length === 0) return null;
  return (
    <div data-chips className={s.chips}>
      {props.showAll && (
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
      )}
      {props.accounts.map((a) => (
        <AccountChip
          key={a.id}
          account={a}
          unread={accountUnread(props.unread, a.id)}
          error={props.health[a.id]?.level === 'error'}
          active={props.activeAccount === a.id}
          showColor={props.showColor}
        />
      ))}
    </div>
  );
}

/** The account's notifications are off (its menu turns them back on). */
function MutedMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={13}
      height={13}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, opacity: 0.55 }}
    >
      <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0M4 4l16 16" />
    </svg>
  );
}

function AccountChip(props: {
  account: Account;
  unread: AccountUnread;
  error: boolean;
  active: boolean;
  showColor: boolean;
}) {
  const { account, unread, error, active, showColor } = props;
  const folders = useFolders(account.id, true);
  const inbox = folders.data?.find((f) => folderRole(f) === 'inbox')?.path ?? 'INBOX';
  const n = unread.state === 'unknown' ? 0 : unread.count;
  const label = n > 0 ? `${account.name}, ${unreadSpoken(unread)}` : account.name;
  return (
    <Link
      href={folderHref(account.id, inbox)}
      aria-current={active ? 'page' : undefined}
      data-chip
      className={cx(s.chip, !showColor && s.chipAll, active && s.chipActive)}
      style={
        showColor ? { background: accountColor(account), color: onColor(accountColor(account)) } : undefined
      }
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
  showColor: boolean;
}) {
  const { account, unread, health, isOpen, onToggle, activeFolder, index, count, onMove, showColor } = props;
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
      <span className={s.accountName}>{account.name}</span>
      {showColor ? <AccountDot color={accountColor(account)} /> : null}
      {account.notifications_muted ? (
        <>
          <MutedMark />
          <span className="sr-only">{t.folderActions.mutedMark}</span>
        </>
      ) : null}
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
      <IconChevronDown
        aria-hidden="true"
        width={16}
        height={16}
        strokeWidth={ACCOUNT_ARROW_STROKE}
        className={cx(s.chevron, !isOpen && s.chevronClosed)}
      />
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
  const { collapsed, toggle, expand } = useCollapsedFolders();
  const key = (path: string) => `${accountId}:${path}`;
  const paths = (set: ReadonlySet<string>) =>
    new Set([...set].filter((k) => k.startsWith(`${accountId}:`)).map((k) => k.slice(accountId.length + 1)));
  // The parents of the folder in the address open when it changes, once: their arrows still fold them after,
  // even if that hides the folder being read.
  const parents = [...ancestorsOf(activeFolder, folders)].map((p) => `${accountId}:${p}`).join('\n');
  useEffect(() => {
    if (parents) expand(parents.split('\n'));
  }, [parents, expand]);
  const hiding = useHiddenFolders();
  const order = useFolderOrder();
  const [showHidden, setShowHidden] = useState(false);
  const [announce, setAnnounce] = useState('');
  // A hidden folder stays while it is the one being read, so the page never points at nothing.
  const isHiddenRow = (f: Folder) =>
    hiding.isHidden(accountId, f.path) && f.path !== activeFolder && folderRole(f) !== 'inbox';
  const hiddenFolders = folders.filter((f) => !f.no_select && isHiddenRow(f));
  const rows = folderTree(
    folders.filter((f) => !isHiddenRow(f)),
    paths(collapsed),
    order.of(accountId),
  );
  const siblings = new Map<string | null, string[]>();
  for (const r of rows) siblings.set(r.parent, [...(siblings.get(r.parent) ?? []), r.folder.path]);
  /** Shows `folder` at index `to` among its siblings: the column's order only, the server is not asked. */
  const place = (folder: Folder, parent: string | null, to: number) => {
    const group = siblings.get(parent) ?? [];
    const known = folders.map((f) => f.path);
    if (order.place(accountId, group, folder.path, to, known))
      setAnnounce(t.folderActions.placed(folderLabel(folder), to + 1, group.length));
  };
  const treeRows = rows.map(({ folder: f, depth, expandable, parent }) => {
    const folded = expandable && collapsed.has(key(f.path));
    const group = siblings.get(parent) ?? [];
    const index = group.indexOf(f.path);
    const reorder: Reorder = {
      up: index > 0 ? () => place(f, parent, index - 1) : null,
      down: index < group.length - 1 ? () => place(f, parent, index + 1) : null,
    };
    return (
      <FolderDropZone
        key={f.id}
        accountId={accountId}
        target={f.path}
        label={folderLabel(f)}
        source={{ folder: f, list: folders }}
        placing={{
          siblings: group,
          index,
          // Below an open folder come its subfolders, not its next sibling: no gap to drop into there.
          after: !expandable || folded,
          onPlace: (path, slot) => {
            const moved = folders.find((x) => x.path === path);
            if (moved) place(moved, parent, slotIndex(group, path, slot));
          },
        }}
        onLinger={folded ? () => toggle(key(f.path)) : undefined}
        className={cx(s.folderRow, activeFolder === f.path && s.folderRowActive)}
        depth={depth}
        onKeyDown={
          expandable
            ? (e) => {
                // → opens a folded folder, ← folds an open one, as in a tree.
                if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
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
            onPress={() => toggle(key(f.path))}
          >
            <IconChevronDown
              aria-hidden="true"
              width={16}
              height={16}
              strokeWidth={FOLDER_ARROW_STROKE}
              className={cx(s.chevron, folded && s.chevronClosed)}
            />
          </AriaButton>
        ) : null}
        {f.no_select ? (
          <AriaButton
            className={s.noselect}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onPress={() => toggle(key(f.path))}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) {
                e.continuePropagation();
                return;
              }
              e.preventDefault();
              const move = e.key === 'ArrowUp' ? reorder.up : reorder.down;
              if (move && e.target instanceof HTMLElement) {
                move();
                keepFocus(e.target);
              }
            }}
          >
            <IconFolder />
            <span className={s.noselectLabel}>{folderLabel(f)}</span>
          </AriaButton>
        ) : (
          <FolderNavItem
            folder={f}
            href={folderHref(accountId, f.path)}
            icon={folderIcon(f)}
            count={folderCount(f)}
            countLabel={t.unread}
            countUnconfirmed={folderCountUnconfirmed(f)}
            isActive={activeFolder === f.path}
            className={s.folderLink}
            reorder={reorder}
          />
        )}
      </FolderDropZone>
    );
  });
  return (
    <>
      {treeRows}
      <p role="status" className="sr-only">
        {announce}
      </p>
      {hiddenFolders.length > 0 && (
        <div className={s.hiddenGroup}>
          <AriaButton
            className={s.hiddenToggle}
            aria-expanded={showHidden}
            onPress={() => setShowHidden((v) => !v)}
          >
            {t.folderActions.hiddenFolders(hiddenFolders.length)}
            <span aria-hidden="true" className={s.hiddenGlyph}>
              {showHidden ? '▾' : '▸'}
            </span>
          </AriaButton>
          {showHidden &&
            hiddenFolders.map((f) => (
              <div key={f.id} className={s.folderRow}>
                <FolderNavItem
                  folder={f}
                  href={folderHref(accountId, f.path)}
                  icon={folderIcon(f)}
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

/** Where a dragged folder lands on a row: in the gap above or below it (display order), or under it (a move). */
type Zone = 'before' | 'after' | 'into';

/**
 * A place a dragged folder can be dropped: a folder row or an account's header (`target` null: the top of the
 * account). Dropped in the middle of a row, the folder goes under it, on the server (a move, with "Annuler").
 * A row of the same parent (`placing`) also takes it in the gap above or below, its top and bottom thirds: that
 * only changes the order the column shows, nothing reaches the server. While a folder is dragged, the places
 * that would refuse it are greyed, a line marks the gap and a lit row the move. A folder row is also what is
 * dragged (`source`). Hovering a folded folder for LINGER_OPEN_MS opens it (`onLinger`), for folders and messages
 * alike.
 */
function FolderDropZone(props: {
  accountId: string;
  target: MoveTarget;
  label: string;
  source?: { folder: Folder; list: Folder[] } | undefined;
  placing?:
    | {
        siblings: string[];
        index: number;
        /** Whether the gap below the row takes a folder. */
        after: boolean;
        /** `slot`: the gap the folder was dropped into, 0 above the first sibling. */
        onPlace: (path: string, slot: number) => void;
      }
    | undefined;
  onLinger?: (() => void) | undefined;
  className?: string;
  /** How deep the folder is in its account's tree: its row steps in by `indentOf(depth)`. */
  depth?: number;
  onKeyDown?: ((e: KeyboardEvent) => void) | undefined;
  children: ReactNode;
}) {
  const { accountId, target, label, source, placing, onLinger } = props;
  const drag = useDraggedFolder();
  const actions = useFolderActions(accountId);
  const [over, setOver] = useState<Zone | null>(null);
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
  const canPlace = (d: typeof drag) =>
    !!placing &&
    !!d &&
    d.accountId === accountId &&
    d.folder.path !== source?.folder.path &&
    placing.siblings.includes(d.folder.path);
  const zoneOf = (e: DragEvent): Zone | null => {
    const d = draggedFolder();
    const into = dropCheck(d, accountId, target) === 'ok';
    if (!placing || !canPlace(d)) return into ? 'into' : null;
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    // A row that would refuse the move splits in two halves instead of three thirds.
    const edge = into ? 1 / 3 : 1 / 2;
    if (y < edge) return 'before';
    if (y > 1 - edge) return placing.after ? 'after' : into ? 'into' : 'before';
    return into ? 'into' : 'before';
  };
  const check = dropCheck(drag, accountId, target);
  const refused = !!drag && check !== 'ok' && !canPlace(drag);
  const isSource = !!drag && drag.accountId === accountId && drag.folder.path === source?.folder.path;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a mouse shortcut for the menu's "Déplacer vers…", "Monter" and "Descendre"
    <div
      className={cx(
        props.className,
        refused && s.dropNo,
        over === 'into' && s.dropOver,
        over === 'before' && s.placeBefore,
        over === 'after' && s.placeAfter,
        isSource && s.dragSource,
      )}
      style={
        props.depth
          ? ({
              paddingLeft: indentOf(props.depth),
              '--row-lead': `${indentOf(props.depth)}px`,
            } as CSSProperties)
          : undefined
      }
      data-indent={props.depth || undefined}
      data-folder-drop={target ?? ''}
      data-drop-zone={over ?? undefined}
      onKeyDown={props.onKeyDown}
      data-drop-refused={refused || undefined}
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
              // A move onto a folder, a copy onto Favoris: a drop effect the source does not allow never drops.
              e.dataTransfer.effectAllowed = 'copyMove';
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
        const zone = zoneOf(e);
        if (zone !== over) setOver(zone);
        if (!zone) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        disarm();
        setOver(null);
      }}
      onDrop={(e) => {
        disarm();
        setOver(null);
        if (!e.dataTransfer.types.includes(FOLDER_DRAG)) return;
        e.preventDefault();
        e.stopPropagation();
        const zone = zoneOf(e);
        const d = draggedFolder();
        endFolderDrag();
        if (!d || !zone) return;
        if (zone !== 'into') {
          // Display order only: never a rename or a move on the server.
          placing?.onPlace(d.folder.path, zone === 'before' ? placing.index : placing.index + 1);
          return;
        }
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
