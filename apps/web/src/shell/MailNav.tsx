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
import { SmartFolders } from '../search/SmartFolders.tsx';
import { t } from '../strings.ts';
import type { AccountHealth } from '../syncstatus/health.ts';
import { HealthTooltip, SyncDot } from '../syncstatus/SyncDot.tsx';
import { useAccountHealths } from '../syncstatus/useHealth.ts';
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
          <p className={s.note} role="alert">
            {t.accountsError}
          </p>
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
