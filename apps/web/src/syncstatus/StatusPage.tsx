// État de la synchronisation: for each account, the last successful sync, IDLE or polling, the error and
// what to do about it, the backfill, then each folder with the server's numbers beside Plimail's own.
import type { BackfillProgress } from '@plimail/client';
import { Button, IconButton, Skeleton } from '@plimail/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { Button as AriaButton, Link } from 'react-aria-components';
import { type Account, type Folder, useFolders } from '../app/api.ts';
import { formatDate, formatNumber } from '../i18n/core.ts';
import { encryptionText } from '../settings/accounts/errors.ts';
import { oauthStartHref } from '../settings/accounts/oauthParams.ts';
import page from '../settings/FullPage.module.css';
import { folderLabel, sidebarFolders } from '../shell/folders.ts';
import {
  type AccountHealth,
  agoLabel,
  backfillPercent,
  type Cause,
  causeOf,
  folderCheck,
  folderStatusOf,
  modeLabel,
  serverCounts,
} from './health.ts';
import { useReconnect, useSyncFolder, useSyncNow } from './queries.ts';
import type { AccountSyncStatus } from './routes.ts';
import { SyncDot } from './SyncDot.tsx';
import s from './SyncStatus.module.css';
import { ts } from './strings.ts';
import { useAccountHealths } from './useHealth.ts';

const n = (v: number) => formatNumber(v);

function dateTime(iso: string): string {
  return formatDate(iso, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function StatusPage({ focus }: { focus?: string }) {
  const h = useAccountHealths(15_000);
  return (
    <div className={page.scroll}>
      <div className={page.column}>
        <h1 className={page.title}>{ts.title}</h1>
        <p className={page.sub}>{ts.sub}</p>
        <p className={s.live}>
          <SyncDot level={h.sync.reconnecting ? 'warn' : 'ok'} />
          {ts.live.label} : <strong>{h.sync.reconnecting ? ts.live.down : ts.live.on}</strong>
        </p>
        {h.accountsError ? (
          <p role="alert" className={s.loadError}>
            {ts.loadError}
          </p>
        ) : !h.accounts ? (
          <div role="status" aria-label={ts.title}>
            <Skeleton height={160} />
          </div>
        ) : h.accounts.length === 0 ? (
          <p className={s.note}>{ts.noAccounts}</p>
        ) : (
          <div className={s.accounts}>
            {h.accounts.map((a) => {
              const health = h.health[a.id];
              return health ? (
                <AccountCard
                  key={a.id}
                  account={a}
                  health={health}
                  status={h.status.byAccount[a.id] ?? null}
                  statusAvailable={h.status.available}
                  backfill={h.sync.accounts[a.id]?.backfill ?? null}
                  focused={focus === a.id}
                  alone={h.accounts?.length === 1}
                  now={h.now}
                />
              ) : null;
            })}
          </div>
        )}
      </div>
    </div>
  );
}

type CardProps = {
  account: Account;
  health: AccountHealth;
  status: AccountSyncStatus | null;
  statusAvailable: boolean;
  backfill: BackfillProgress | null;
  focused: boolean;
  alone: boolean;
  now: Date;
};

function AccountCard({ account, health, status, statusAvailable, backfill, focused, alone, now }: CardProps) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(focused || alone);
  const syncNow = useSyncNow(account.id);
  const reconnect = useReconnect(account.id);
  // Opened from a dot or a notification: bring that account into view and give it the focus.
  useEffect(() => {
    if (!focused) return;
    card.current?.scrollIntoView?.({ block: 'start' });
    heading.current?.focus();
  }, [focused]);

  const enabled = account.enabled !== false;
  const last = account.last_sync ? new Date(account.last_sync) : null;
  const mode = status ? modeLabel(status) : null;
  return (
    <section
      ref={card}
      aria-labelledby={headingId}
      className={[s.card, focused && s.focused].filter(Boolean).join(' ')}
    >
      <div className={s.head}>
        <div className={s.name}>
          <h2 id={headingId} ref={heading} tabIndex={-1} className={s.cardTitle}>
            {account.name}
          </h2>
          <span className={s.email}>{account.email_address}</span>
        </div>
        <span className={s.plate} data-level={health.level}>
          <SyncDot level={health.level} />
          {ts.level[health.level]}
        </span>
        {enabled && (
          <div className={s.headActions}>
            <Button isDisabled={syncNow.isPending} onPress={() => syncNow.mutate()}>
              {syncNow.isSuccess ? ts.actions.syncing : ts.actions.syncNow}
            </Button>
            {!health.cause && (
              <Button isDisabled={reconnect.isPending} onPress={() => reconnect.mutate()}>
                {reconnect.isPending ? ts.actions.reconnecting : ts.actions.reconnect}
              </Button>
            )}
          </div>
        )}
      </div>

      {health.cause && enabled && (
        <Failure
          account={account}
          cause={health.cause}
          reconnect={reconnect}
          raw={account.sync_error ?? status?.recentErrors[0]?.error ?? null}
        />
      )}
      {syncNow.isError && (
        <p role="alert" className={s.loadError}>
          {ts.actions.failed}
        </p>
      )}

      <dl className={s.facts}>
        <div className={s.fact}>
          <dt>{ts.lastSync}</dt>
          <dd>
            {last ? (
              <>
                {agoLabel(last, now)}
                <span className={s.factHint}>{dateTime(last.toISOString())}</span>
              </>
            ) : (
              ts.never
            )}
          </dd>
        </div>
        <div className={s.fact}>
          <dt>{ts.mode.label}</dt>
          <dd>
            {!enabled ? (
              ts.mode.disconnected
            ) : status ? (
              <>
                {mode ?? ts.mode.unknown}
                <span className={s.factHint}>
                  {status.mode === 'idle'
                    ? ts.mode.idleHint
                    : status.mode === 'poll'
                      ? ts.mode.pollHint
                      : ts.mode.unknownHint}
                </span>
              </>
            ) : (
              <>
                {ts.mode.unknown}
                <span className={s.factHint}>{ts.mode.unknownHint}</span>
              </>
            )}
          </dd>
        </div>
        <div className={s.fact}>
          <dt>{ts.stateLabel}</dt>
          <dd>{health.label}</dd>
        </div>
        {backfill && (
          <div className={s.fact}>
            <dt>{ts.backfill.label}</dt>
            <dd>
              <Backfill progress={backfill} />
            </dd>
          </div>
        )}
      </dl>

      <h3 className={s.sub}>{ts.errors.title}</h3>
      {status ? (
        status.recentErrors.length === 0 ? (
          <p className={s.note}>{ts.errors.none}</p>
        ) : (
          <ul className={s.errors}>
            {status.recentErrors.map((e) => (
              <li key={`${e.at}-${e.code}`}>
                <span className={s.when}>{dateTime(e.at)}</span>
                <span>
                  {causeOf(e.code).title} <span className={s.raw}>({e.error})</span>
                </span>
              </li>
            ))}
          </ul>
        )
      ) : (
        <p className={s.note}>{statusAvailable ? ts.errors.none : ts.errors.unavailable}</p>
      )}

      <Folders account={account} status={status} open={open} onToggle={() => setOpen((o) => !o)} now={now} />
    </section>
  );
}

function Backfill({ progress }: { progress: BackfillProgress }) {
  const percent = backfillPercent(progress);
  const text =
    progress.synced === 0 && progress.total === null
      ? ts.backfill.starting
      : ts.backfill.progress(progress.synced, progress.total);
  return (
    <>
      <span className={s.mono}>{percent === null ? text : `${percent} %`}</span>
      {percent !== null && <span className={s.factHint}>{text}</span>}
      <div
        role="progressbar"
        aria-label={ts.backfill.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={text}
        className={s.bar}
      >
        {percent !== null && <div className={s.barFill} style={{ width: `${percent}%` }} />}
      </div>
    </>
  );
}

function Failure({
  account,
  cause,
  reconnect,
  raw,
}: {
  account: Account;
  cause: Cause;
  reconnect: ReturnType<typeof useReconnect>;
  raw: string | null;
}) {
  const report = reconnect.data;
  const failedAgain = report && 'connection' in report && report.connection === 'failed';
  const connected = report && 'connection' in report && report.connection === 'connected';
  return (
    <div role="alert" className={s.failure}>
      <SyncDot level="error" />
      <div className={s.failureText}>
        <strong>{cause.title}</strong>
        <span>{cause.hint}</span>
        {raw && <span className={s.raw}>{encryptionText(raw) ?? raw}</span>}
      </div>
      <div className={s.failureActions}>
        <span role="status" className={s.result}>
          {failedAgain ? ts.actions.stillFailing : connected ? ts.actions.connected : ''}
        </span>
        {cause.action === 'reauth' && account.oauth_provider ? (
          <a className={s.link} href={oauthStartHref(account.oauth_provider, { accountId: account.id })}>
            {ts.actions.reauth}
          </a>
        ) : cause.action === 'password' ? (
          <Link className={s.link} href="/settings/accounts">
            {ts.actions.password}
          </Link>
        ) : cause.action === 'settings' ? (
          <Link className={s.link} href="/settings/accounts">
            {ts.actions.settings}
          </Link>
        ) : null}
        <Button isDisabled={reconnect.isPending} onPress={() => reconnect.mutate()}>
          {reconnect.isPending
            ? ts.actions.reconnecting
            : cause.action === 'reconnect'
              ? ts.actions.reconnect
              : ts.actions.retry}
        </Button>
      </div>
    </div>
  );
}

function IconRefresh() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M20 11a8 8 0 0 0-14.7-4.3L4 8M4 4v4h4M4 13a8 8 0 0 0 14.7 4.3L20 16M20 20v-4h-4" />
    </svg>
  );
}

function Folders({
  account,
  status,
  open,
  onToggle,
  now,
}: {
  account: Account;
  status: AccountSyncStatus | null;
  open: boolean;
  onToggle: () => void;
  now: Date;
}) {
  const panelId = useId();
  const folders = useFolders(account.id, open);
  const syncFolder = useSyncFolder(account.id);
  const list = folders.data ? sidebarFolders(folders.data) : null;
  return (
    <>
      <AriaButton
        className={s.toggle}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onPress={onToggle}
      >
        <span aria-hidden="true" className={s.chevron}>
          {open ? '▾' : '▸'}
        </span>
        {list ? ts.folders.toggle(list.length) : ts.folders.title}
      </AriaButton>
      {open && (
        <div id={panelId}>
          {folders.isPending ? (
            <Skeleton height={14} />
          ) : folders.isError ? (
            <p role="alert" className={s.loadError}>
              {ts.folders.loadError}
            </p>
          ) : !list || list.length === 0 ? (
            <p className={s.note}>{ts.folders.empty}</p>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th scope="col">{ts.folders.folder}</th>
                  <th scope="col">{ts.folders.server}</th>
                  <th scope="col">
                    {ts.folders.local} <span className={s.qualifier}>{ts.folders.cached}</span>
                  </th>
                  <th scope="col">{ts.folders.lastSync}</th>
                  <th scope="col">{ts.folders.check}</th>
                  <th scope="col">
                    <span className="sr-only">{ts.actions.syncNow}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((f) => (
                  <FolderRow
                    key={f.id}
                    folder={f}
                    folderStatus={folderStatusOf(status, f.path)}
                    statusAvailable={status !== null}
                    onResync={() => syncFolder.mutate(f.path)}
                    resyncing={syncFolder.isPending && syncFolder.variables === f.path}
                    now={now}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  );
}

function FolderRow({
  folder,
  folderStatus,
  statusAvailable,
  onResync,
  resyncing,
  now,
}: {
  folder: Folder;
  folderStatus: ReturnType<typeof folderStatusOf>;
  statusAvailable: boolean;
  onResync: () => void;
  resyncing: boolean;
  now: Date;
}) {
  const label = folderLabel(folder);
  const server = serverCounts(folder);
  const check = folderCheck({ ...folder, synced: folderStatus?.synced });
  const local =
    folder.cached_total_count === null
      ? ts.unknown
      : ts.folders.total(n(folder.cached_total_count), n(folder.cached_unread_count ?? 0));
  const lastSync = folderStatus?.lastSyncAt ? new Date(folderStatus.lastSyncAt) : null;
  return (
    <tr>
      <th scope="row" className={s.rowHead}>
        {label}
      </th>
      <td>
        {server.kind === 'unknown' ? (
          <span className={s.unknownCount}>{ts.folders.notKnown}</span>
        ) : (
          <>
            <span className={s.mono}>
              {ts.folders.total(n(server.total), server.unread === null ? '?' : n(server.unread))}
            </span>
            {server.stale && (
              <span className={s.qualifier} title={ts.folders.staleHint}>
                {ts.folders.stale}
                {server.observedAt ? `, ${agoLabel(new Date(server.observedAt), now)}` : ''}
              </span>
            )}
          </>
        )}
      </td>
      <td>
        <span className={s.mono}>{local}</span>
      </td>
      <td>{lastSync ? agoLabel(lastSync, now) : statusAvailable ? ts.never : ts.unknown}</td>
      <td>
        <span className={s.check} data-check={check}>
          {check === 'ok'
            ? ts.folders.ok
            : check === 'mismatch'
              ? ts.folders.mismatch
              : check === 'stale'
                ? ts.folders.stale
                : check === 'not_synced'
                  ? ts.folders.notSynced
                  : ts.folders.notKnown}
        </span>
      </td>
      <td>
        <IconButton
          size="sm"
          aria-label={ts.actions.resyncFolder(label)}
          icon={<IconRefresh />}
          isDisabled={resyncing}
          onPress={onResync}
        />
      </td>
    </tr>
  );
}
