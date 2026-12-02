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
import { type Account, useAccounts, useFolders, useUnreadCounts } from '../app/api.ts';
import { AccountRow, FolderNavItem, MailViewsNav } from '../screens/mail/FolderNav.tsx';
import { SmartFolders } from '../search/SmartFolders.tsx';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import { type FolderRole, folderCount, folderRole, sidebarFolders } from './folders.ts';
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
        <MailViewsNav />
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
  isOpen: boolean;
  onToggle: () => void;
  activeFolder: string | undefined;
}) {
  const { account, unread, isOpen, onToggle, activeFolder } = props;
  const panelId = useId();
  const folders = useFolders(account.id, isOpen);
  return (
    <>
      <AccountRow accountId={account.id} accountName={account.name}>
        <AriaButton
          className={s.account}
          aria-expanded={isOpen}
          aria-controls={isOpen ? panelId : undefined}
          onPress={onToggle}
        >
          <span aria-hidden="true" className={s.chevron}>
            {isOpen ? '▾' : '▸'}
          </span>
          <span className={s.accountName}>{account.name}</span>
          {unread ? (
            <Badge className={s.accountCount} label={t.unread(unread)}>
              {unread}
            </Badge>
          ) : null}
        </AriaButton>
      </AccountRow>
      {isOpen && (
        <div id={panelId} className={s.folders}>
          {folders.isPending ? (
            <Skeleton height={14} className={s.skeletonRow} />
          ) : folders.isError ? (
            <LoadError message={t.foldersError} onRetry={() => void folders.refetch()} />
          ) : (
            sidebarFolders(folders.data).map((f) => (
              <FolderNavItem
                key={f.id}
                folder={f}
                href={folderHref(account.id, f.path)}
                icon={roleIcon[folderRole(f)]}
                count={folderCount(f)}
                countLabel={t.unread}
                isActive={activeFolder === f.path}
              />
            ))
          )}
        </div>
      )}
    </>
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
