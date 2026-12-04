// The folders of the left column, as the mail screen extends them: each one takes dropped messages, and
// has a menu (its "…" button, or a right click) to create a subfolder, rename, empty or delete it. The
// account row gets "Nouveau dossier". Every change that loses mail asks first.
import { ApiError, NetworkError, route } from '@plimail/client';
import { cx, IconButton, NavItem, type NavItemProps } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { type ReactNode, useRef, useState } from 'react';
import { Menu, MenuItem, Popover } from 'react-aria-components';
import { api, type Folder, useUnreadCounts } from '../../app/api.ts';
import { ot } from '../../offline/strings.ts';
import { folderLabel, folderRole } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import { keys } from './cache.ts';
import { ConfirmDialog, NameDialog } from './Dialogs.tsx';
import { useFolderDrop } from './dnd.ts';
import f from './FolderNav.module.css';
import { useFavoriteFolders } from './favoriteFolders.ts';
import { useHiddenFolders } from './hiddenFolders.ts';
import { IconClock, IconMore, IconScheduled } from './icons.tsx';
import { notify } from './Notices.tsx';
import menu from './Popover.module.css';
import { requireNetwork } from './queries.ts';

type Pending =
  | { kind: 'create'; parentPath: string | null; parentLabel: string | null }
  | { kind: 'rename' }
  | { kind: 'delete' }
  | { kind: 'empty' };

function folderHref(accountId: string, path: string): string {
  return `/mail/${encodeURIComponent(accountId)}/${encodeURIComponent(path)}`;
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof NetworkError) return t.messages.errors.network;
  if (err instanceof ApiError && err.status === 409) return t.folderActions.errors.busy;
  if (err instanceof ApiError && err.status === 404) return t.folderActions.errors.accountGone;
  return fallback;
}

/** Folder changes on contract routes; each refetches the account's folders afterwards. */
function useFolderActions(accountId: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['mail.listFolders', { id: accountId }] });
    void qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
  };
  const isShown = (path: string) => pathname === folderHref(accountId, path);

  return {
    create: async (name: string, parentPath: string | null) => {
      if (!requireNetwork(ot.folderNeedsNetwork)) return;
      try {
        // A subfolder is the parent's path and the name; the server splits on "/" and applies its own
        // delimiter (#203).
        const res = await api.call(route('mail.createFolder'), { body: { accountId, name, parentPath } });
        notify(t.folderActions.done.created(name), 'info');
        refresh();
        void navigate({ to: folderHref(accountId, res.path) as never });
      } catch (err) {
        notify(errorText(err, t.folderActions.errors.create));
      }
    },
    rename: async (folder: Folder, newName: string) => {
      if (!requireNetwork(ot.folderNeedsNetwork)) return;
      try {
        const res = await api.call(route('mail.renameFolder'), {
          body: { accountId, oldPath: folder.path, newName },
        });
        refresh();
        if (isShown(folder.path)) void navigate({ to: folderHref(accountId, res.newPath) as never });
      } catch (err) {
        notify(errorText(err, t.folderActions.errors.rename));
      }
    },
    remove: async (folder: Folder) => {
      if (!requireNetwork(ot.folderNeedsNetwork)) return;
      try {
        await api.call(route('mail.deleteFolder'), { body: { accountId, path: folder.path } });
        notify(t.folderActions.done.deleted(folderLabel(folder)), 'info');
        refresh();
        if (isShown(folder.path)) void navigate({ to: folderHref(accountId, 'INBOX') as never });
      } catch (err) {
        notify(errorText(err, t.folderActions.errors.delete));
      }
    },
    empty: async (folder: Folder) => {
      if (!requireNetwork(ot.folderNeedsNetwork)) return;
      try {
        // 202: the server empties in the background and says so over /ws (`folder_emptied`).
        await api.call(route('mail.emptyFolder'), { body: { accountId, path: folder.path } });
        notify(t.folderActions.done.emptying(folderLabel(folder)), 'info');
        void qc.invalidateQueries({ queryKey: keys.lists });
        refresh();
      } catch (err) {
        notify(errorText(err, t.folderActions.errors.empty));
      }
    },
  };
}

/** The folder menu: a "…" button over the count, also opened by a right click on the folder. */
function ActionsMenu({
  label,
  items,
  onAction,
  children,
  className,
}: {
  label: string;
  items: { id: string; text: string }[];
  onAction: (id: string) => void;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLDivElement>(null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a right click opens the menu that the "…" button opens for everyone
    <div
      ref={trigger}
      className={cx(f.row, open && f.open, className)}
      onContextMenu={(e) => {
        e.preventDefault();
        setOpen(true);
      }}
    >
      {children}
      <IconButton
        size="sm"
        className={f.more}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open || undefined}
        icon={<IconMore size="sm" />}
        onPress={() => setOpen(true)}
      />
      <Popover
        triggerRef={trigger}
        isOpen={open}
        onOpenChange={setOpen}
        placement="bottom end"
        className={menu.popover}
        aria-label={label}
      >
        <Menu
          aria-label={label}
          className={menu.menu}
          autoFocus="first"
          onAction={(key) => onAction(String(key))}
          onClose={() => setOpen(false)}
        >
          {items.map((it) => (
            <MenuItem key={it.id} id={it.id} className={menu.item}>
              {it.text}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </div>
  );
}

/** One folder of an account in the left column. */
export function FolderNavItem({
  folder,
  accountName,
  ...nav
}: { folder: Folder; accountName?: string } & Omit<Extract<NavItemProps, { variant?: 'item' }>, 'children'>) {
  const label = folderLabel(folder);
  const role = folderRole(folder);
  const { isOver, dropProps } = useFolderDrop(folder.account_id, folder.path, label);
  const actions = useFolderActions(folder.account_id);
  const hiding = useHiddenFolders();
  const isHidden = hiding.isHidden(folder.account_id, folder.path);
  const favorites = useFavoriteFolders();
  const isFavorite = favorites.isFavorite(folder.account_id, folder.path);
  const [pending, setPending] = useState<Pending | null>(null);
  const [opening, setOpening] = useState(0);
  const a = t.folderActions;

  const items = [
    { id: 'favorite', text: isFavorite ? a.unfavorite : a.favorite },
    { id: 'create', text: a.newSubfolder },
    ...(role === 'other' ? [{ id: 'rename', text: a.rename }] : []),
    ...(role === 'trash' || role === 'junk' ? [{ id: 'empty', text: a.empty(label) }] : []),
    ...(role === 'other' ? [{ id: 'delete', text: a.delete }] : []),
    // The inbox is where mail lands: it cannot be hidden.
    ...(role === 'inbox' ? [] : [{ id: 'hide', text: isHidden ? a.unhide : a.hide }]),
  ];

  const open = (next: Pending) => {
    setOpening((n) => n + 1);
    setPending(next);
  };
  const close = () => setPending(null);

  return (
    <>
      <ActionsMenu
        label={a.menu(label)}
        items={items}
        className={isOver ? f.dropping : undefined}
        onAction={(id) => {
          if (id === 'create') open({ kind: 'create', parentPath: folder.path, parentLabel: label });
          else if (id === 'rename') open({ kind: 'rename' });
          else if (id === 'delete') open({ kind: 'delete' });
          else if (id === 'empty') open({ kind: 'empty' });
          else if (id === 'favorite') favorites.setFavorite(folder.account_id, folder.path, !isFavorite);
          else if (id === 'hide') hiding.setHidden(folder.account_id, folder.path, !isHidden);
        }}
      >
        <div className={f.drop} {...dropProps}>
          <NavItem {...nav}>
            {label}
            {accountName ? <span className={f.account}> · {accountName}</span> : null}
          </NavItem>
        </div>
      </ActionsMenu>
      {pending?.kind === 'create' || pending?.kind === 'rename' ? (
        <NameDialog
          key={opening}
          open
          title={
            pending.kind === 'create'
              ? a.newSubfolderTitle(pending.parentLabel ?? label)
              : a.renameTitle(label)
          }
          hint={pending.kind === 'create' ? a.nestedHint : undefined}
          initial={pending.kind === 'rename' ? folder.name : ''}
          submit={pending.kind === 'create' ? a.createSubmit : a.renameSubmit}
          onCancel={close}
          onSubmit={(name) => {
            close();
            if (pending.kind === 'create') void actions.create(name, folder.path);
            else void actions.rename(folder, name);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={pending?.kind === 'delete'}
        title={a.deleteTitle(label)}
        body={a.deleteBody}
        confirm={a.deleteConfirm}
        onCancel={close}
        onConfirm={() => {
          close();
          void actions.remove(folder);
        }}
      />
      <ConfirmDialog
        open={pending?.kind === 'empty'}
        title={a.emptyTitle(label)}
        body={a.emptyBody(folder.total_count ?? folder.cached_total_count)}
        confirm={a.emptyConfirm}
        onCancel={close}
        onConfirm={() => {
          close();
          void actions.empty(folder);
        }}
      />
    </>
  );
}

/** The account row of the left column, with "Nouveau dossier" in its menu. */
export function AccountRow({
  accountId,
  accountName,
  children,
}: {
  accountId: string;
  accountName: string;
  children: ReactNode;
}) {
  const actions = useFolderActions(accountId);
  const [opening, setOpening] = useState(0);
  const [creating, setCreating] = useState(false);
  const a = t.folderActions;
  return (
    <>
      <ActionsMenu
        label={a.accountMenu(accountName)}
        items={[{ id: 'create', text: a.newFolder }]}
        onAction={() => {
          setOpening((n) => n + 1);
          setCreating(true);
        }}
      >
        {children}
      </ActionsMenu>
      {creating ? (
        <NameDialog
          key={opening}
          open
          title={a.newFolderTitle(accountName)}
          hint={a.nestedHint}
          initial=""
          submit={a.createSubmit}
          onCancel={() => setCreating(false)}
          onSubmit={(name) => {
            setCreating(false);
            void actions.create(name, null);
          }}
        />
      ) : null}
    </>
  );
}

export const SNOOZED_PATH = '/mail/snoozed';
export const SCHEDULED_PATH = '/mail/scheduled';

/**
 * "Plus tard" (snoozed mail) and "Programmés" (scheduled sends), under "Toutes les boîtes". Each shows only
 * when it holds something, or while it is the page shown.
 */
export function MailViewsNav() {
  const counts = useUnreadCounts();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const snoozed = counts.data?.snoozed ?? 0;
  const scheduled = counts.data?.scheduled.pending ?? 0;
  const attention = counts.data?.scheduled.attention ?? 0;
  return (
    <>
      {snoozed > 0 || pathname === SNOOZED_PATH ? (
        <NavItem
          href={SNOOZED_PATH}
          icon={<IconClock />}
          isActive={pathname === SNOOZED_PATH}
          count={snoozed || null}
          countLabel={t.snooze.countLabel}
        >
          {t.snooze.view}
        </NavItem>
      ) : null}
      {scheduled > 0 || attention > 0 || pathname === SCHEDULED_PATH ? (
        <NavItem
          href={SCHEDULED_PATH}
          icon={<IconScheduled />}
          isActive={pathname === SCHEDULED_PATH}
          count={scheduled + attention || null}
          countLabel={t.scheduled.countLabel}
        >
          {t.scheduled.title}
        </NavItem>
      ) : null}
    </>
  );
}
