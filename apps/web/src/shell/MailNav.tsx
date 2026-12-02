import {
  Badge,
  Button,
  EmptyState,
  IconArchive,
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
import { type DragEvent, type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { AccountDot } from '../accounts/AccountDot.tsx';
import acc from '../accounts/Accounts.module.css';
import { setAccountOpen, useAccountOpen } from '../accounts/collapsed.ts';
import { moveId, sortAccounts } from '../accounts/order.ts';
import { m } from '../accounts/strings.ts';
import { type AccountUnread, accountUnread, totalUnread, unreadText } from '../accounts/unread.ts';
import { useReorderAccounts } from '../accounts/useOrder.ts';
import { type Account, useAccounts, useFolders, useUnreadCounts } from '../app/api.ts';
import { t } from '../strings.ts';
import { type FolderRole, folderCount, folderLabel, folderRole, sidebarFolders } from './folders.ts';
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

function unreadSpeech(u: AccountUnread): string {
  if (u.state === 'unknown' || u.count <= 0) return '';
  return u.state === 'stale' ? m.unreadStale(u.count) : m.unread(u.count);
}

export function folderHref(accountId: string, path: string): string {
  return `/mail/${encodeURIComponent(accountId)}/${encodeURIComponent(path)}`;
}

export function MailNav() {
  const accounts = useAccounts();
  const unread = useUnreadCounts();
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
      <Button variant="primary" icon={<IconCompose />} className={s.primary}>
        {t.compose}
      </Button>
      <nav aria-label={t.mailboxes} className={s.nav}>
        <NavItem
          href="/mail"
          icon={<IconInbox />}
          isActive={pathname === '/mail' || pathname === '/mail/'}
          count={total}
          countLabel={t.unread}
        >
          {t.allInboxes}
        </NavItem>
        <div className={s.spacer} />
        {accounts.isPending ? (
          <AccountsSkeleton />
        ) : accounts.isError ? (
          <p className={s.note} role="alert">
            {t.accountsError}
          </p>
        ) : accounts.data.length === 0 ? (
          <EmptyState level={2} title={t.noAccounts} description={t.noAccountsHint} />
        ) : (
          ordered.map((a, i) => (
            <AccountFolders
              key={a.id}
              account={a}
              unread={accountUnread(unread.data, a.id)}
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
      </nav>
    </>
  );
}

function AccountFolders(props: {
  account: Account;
  unread: AccountUnread;
  isOpen: boolean;
  onToggle: () => void;
  activeFolder: string | undefined;
  index: number;
  count: number;
  /** `slot`: `to` is a gap between rows (a drop), not the row's new index (a key). */
  onMove: (id: string, to: number, slot?: boolean) => void;
}) {
  const { account, unread, isOpen, onToggle, activeFolder, index, count, onMove } = props;
  const panelId = useId();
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
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the drag is a mouse shortcut, Alt + arrows does the same from the keyboard
    <div
      draggable
      data-account-row={account.id}
      className={
        drag === 'dragging'
          ? acc.dragging
          : drag === 'over-before'
            ? acc.dropBefore
            : drag === 'over-after'
              ? acc.dropAfter
              : undefined
      }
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
      <AriaButton
        className={s.account}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        aria-description={count > 1 ? m.reorder.hint : undefined}
        onPress={onToggle}
        onKeyDown={onKey}
      >
        <span aria-hidden="true" className={s.chevron}>
          {isOpen ? '▾' : '▸'}
        </span>
        <AccountDot color={account.color} />
        <span className={s.accountName}>{account.name}</span>
        {badge ? (
          <Badge className={s.accountCount} label={unreadSpeech(unread)}>
            {badge}
          </Badge>
        ) : null}
      </AriaButton>
      {isOpen && (
        <div id={panelId} className={s.folders}>
          {folders.isPending ? (
            <Skeleton height={14} className={s.skeletonRow} />
          ) : folders.isError ? (
            <p className={s.note}>{t.foldersError}</p>
          ) : (
            sidebarFolders(folders.data).map((f) => (
              <NavItem
                key={f.id}
                href={folderHref(account.id, f.path)}
                icon={roleIcon[folderRole(f)]}
                count={folderCount(f)}
                countLabel={t.unread}
                isActive={activeFolder === f.path}
              >
                {folderLabel(f)}
              </NavItem>
            ))
          )}
        </div>
      )}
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
