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
import { type ReactNode, useId, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { type Account, type Folder, useAccounts, useFolders, useUnreadCounts } from '../app/api.ts';
import { SmartFolders } from '../search/SmartFolders.tsx';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import type { AccountHealth } from '../syncstatus/health.ts';
import { HealthTooltip, SyncDot } from '../syncstatus/SyncDot.tsx';
import { useAccountHealths } from '../syncstatus/useHealth.ts';
import { useCollapsedFolders } from './collapsed.ts';
import { ancestorsOf, type FolderRole, folderCount, folderLabel, folderRole, folderTree } from './folders.ts';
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

export function folderHref(accountId: string, path: string): string {
  return `/mail/${encodeURIComponent(accountId)}/${encodeURIComponent(path)}`;
}

export function MailNav() {
  const accounts = useAccounts();
  const unread = useUnreadCounts();
  const { health } = useAccountHealths();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const params = useParams({ strict: false }) as { account?: string; folder?: string };
  // Open by default: the first account, and the one whose folder is shown.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = (a: Account, index: number) => open[a.id] ?? (index === 0 || params.account === a.id);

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
          count={unread.data?.total}
          countLabel={t.unread}
        >
          {t.allInboxes}
        </NavItem>
        <div className={s.spacer} />
        {accounts.isPending ? (
          <AccountsSkeleton />
        ) : accounts.isError ? (
          <LoadError message={t.accountsError} onRetry={() => void accounts.refetch()} />
        ) : accounts.data.length === 0 ? (
          <EmptyState level={2} title={t.noAccounts} description={t.noAccountsHint} />
        ) : (
          accounts.data.map((a, i) => (
            <AccountFolders
              key={a.id}
              account={a}
              unread={unread.data?.byAccount[a.id] ?? null}
              health={health[a.id]}
              isOpen={isOpen(a, i)}
              onToggle={() => setOpen((o) => ({ ...o, [a.id]: !isOpen(a, i) }))}
              activeFolder={params.account === a.id ? params.folder : undefined}
            />
          ))
        )}
        <SmartFolders />
      </nav>
    </>
  );
}

function AccountFolders(props: {
  account: Account;
  unread: number | null;
  health: AccountHealth | undefined;
  isOpen: boolean;
  onToggle: () => void;
  activeFolder: string | undefined;
}) {
  const { account, unread, health, isOpen, onToggle, activeFolder } = props;
  const panelId = useId();
  const stateId = useId();
  const folders = useFolders(account.id, isOpen);
  const button = (
    <AriaButton
      className={s.account}
      aria-expanded={isOpen}
      aria-controls={isOpen ? panelId : undefined}
      aria-describedby={health ? stateId : undefined}
      onPress={onToggle}
    >
      <span aria-hidden="true" className={s.chevron}>
        {isOpen ? '▾' : '▸'}
      </span>
      <span className={s.accountName}>{account.name}</span>
      {health && <SyncDot level={health.level} />}
      {unread ? (
        <Badge className={s.accountCount} label={t.unread(unread)}>
          {unread}
        </Badge>
      ) : null}
    </AriaButton>
  );
  return (
    <>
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
    </>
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
  const rows = folderTree(folders, paths(collapsed), open);
  // Without any sub-folder the column is laid out as before: no room kept for a chevron.
  const anyFold = rows.some((r) => r.expandable);
  return rows.map(({ folder: f, depth, expandable }) => {
    const folded = expandable && collapsed.has(key(f.path)) && !open.has(f.path);
    return (
      <div key={f.id} className={s.folderRow} style={{ paddingLeft: depth * 14 }}>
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
          <NavItem
            href={folderHref(accountId, f.path)}
            icon={roleIcon[folderRole(f)]}
            count={folderCount(f)}
            countLabel={t.unread}
            isActive={activeFolder === f.path}
            className={s.folderLink}
          >
            {folderLabel(f)}
          </NavItem>
        )}
      </div>
    );
  });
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
