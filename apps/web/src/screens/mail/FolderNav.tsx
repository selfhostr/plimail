// The folders of the left column, as the mail screen extends them: each one takes dropped messages (and
// dropped folders, see shell/MailNav.tsx), and has a menu (its "…" button, a right click, the menu key or
// Shift+F10) to create a subfolder, rename it in place (also F2), move it, mark it read, empty or delete
// it. The account row gets "Nouveau dossier". Every change that loses mail asks first; a move can be undone.
import { ApiError, NetworkError, route } from '@plimail/client';
import { cx, IconButton, NavItem, type NavItemProps } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { type KeyboardEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import { Menu, MenuItem, Popover } from 'react-aria-components';
import { AccountDot } from '../../accounts/AccountDot.tsx';
import { api, type Folder, useAccounts, useFolders, useUnreadCounts } from '../../app/api.ts';
import { useFirstScreenDrawn } from '../../app/firstScreen.ts';
import { ot } from '../../offline/strings.ts';
import { folderLabel, folderRole } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import { usePromotions } from '../promotions/state.ts';
import { keys } from './cache.ts';
import { useFolderDrop } from './dnd.ts';
import f from './FolderNav.module.css';
import { useFavoriteFolders } from './favoriteFolders.ts';
import { FolderIcon, type FolderIconName } from './folderIcons.tsx';
import { currentParent, type MoveTarget, subfolderCount } from './folderMove.ts';
import { folderNameError } from './folderName.ts';
import { useHiddenFolders } from './hiddenFolders.ts';
import { IconClock, IconMore, IconNewsletters, IconPromotions, IconScheduled } from './icons.tsx';
import { ConfirmDialog, FolderMovePopover, NameDialog } from './later.tsx';
import { notify } from './Notices.tsx';
import menu from './Popover.module.css';
import { requireNetwork } from './queries.ts';
import { offerUndo } from './undo.ts';

type Pending =
  | { kind: 'create'; parentPath: string | null; parentLabel: string | null }
  | { kind: 'delete' }
  | { kind: 'empty' };

function folderHref(accountId: string, path: string): string {
  return `/mail/${encodeURIComponent(accountId)}/${encodeURIComponent(path)}`;
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof NetworkError) return t.messages.errors.network;
  const e = t.folderActions.errors;
  if (err instanceof ApiError) {
    if (err.code === 'protected') return e.protected;
    if (err.code === 'into_itself') return e.intoItself;
    if (err.code === 'exists') return e.exists;
    if (err.code === 'no_hierarchy') return e.noHierarchy;
    if (err.code === 'not_found') return e.notFound;
    if (err.status === 409) return e.busy;
    if (err.status === 404) return e.accountGone;
  }
  return fallback;
}

/** Folder changes on contract routes; each refetches the account's folders afterwards. */
export function useFolderActions(accountId: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['mail.listFolders', { id: accountId }] });
    void qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
  };
  const isShown = (path: string) => pathname === folderHref(accountId, path);
  /** The page follows the folder shown when it (or the folder holding it) changes path. */
  const follow = (oldPath: string, newPath: string, delimiter: string | null) => {
    const shown = decodeURIComponent(pathname.split('/')[3] ?? '');
    if (!pathname.startsWith(`/mail/${encodeURIComponent(accountId)}/`)) return;
    if (shown === oldPath) void navigate({ to: folderHref(accountId, newPath) as never });
    else if (delimiter && shown.startsWith(`${oldPath}${delimiter}`))
      void navigate({ to: folderHref(accountId, newPath + shown.slice(oldPath.length)) as never });
  };

  const move = async (
    folder: Folder,
    target: MoveTarget,
    where: string,
    /** The folders before the move, to offer "Annuler"; null for the move that takes one back. */
    before: Folder[] | null,
  ): Promise<boolean> => {
    if (!requireNetwork(ot.folderNeedsNetwork)) return false;
    const label = folderLabel(folder);
    try {
      const res = await api.call(route('mail.moveFolder'), {
        body: { accountId, path: folder.path, parentPath: target },
      });
      refresh();
      void qc.invalidateQueries({ queryKey: keys.lists });
      follow(folder.path, res.newPath, folder.delimiter);
      if (before && res.newPath !== folder.path) {
        const moved = { ...folder, path: res.newPath };
        const back = currentParent(before, folder);
        offerUndo(
          target === null ? t.folderActions.done.movedRoot(label) : t.folderActions.done.moved(label, where),
          () => void move(moved, back, '', null),
        );
      }
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'not_found') refresh();
      notify(errorText(err, t.folderActions.errors.move));
      return false;
    }
  };

  return {
    move,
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
        follow(folder.path, res.newPath, folder.delimiter);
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
    markAllRead: async (folder: Folder) => {
      if (!requireNetwork(ot.folderNeedsNetwork)) return;
      try {
        await api.call(route('mail.markAllRead'), { body: { accountId, folder: folder.path } });
        notify(t.folderActions.markAllReadDone(folderLabel(folder)), 'info');
      } catch (err) {
        notify(errorText(err, t.folderActions.errors.markAllRead));
      } finally {
        void qc.invalidateQueries({
          predicate: (q) => typeof q.queryKey[0] === 'string' && q.queryKey[0].startsWith('mail.'),
        });
      }
    },
  };
}

type Item = { id: string; text: string; icon: FolderIconName; disabled?: boolean };

/** The menu key and Shift+F10 open a row's menu, as a right click does. */
const isMenuKey = (e: KeyboardEvent) => e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');

/** The folder menu: a "…" button over the count, also opened by a right click on the folder. */
function ActionsMenu({
  label,
  items,
  onAction,
  onKey,
  children,
  className,
  extra,
}: {
  label: string;
  items: Item[];
  onAction: (id: string) => void;
  /** Other keys of the row (F2 on a folder). */
  onKey?: (e: KeyboardEvent) => void;
  children: ReactNode;
  className?: string;
  /** Rendered after the menu, anchored to the same row (the "Déplacer vers…" picker). */
  extra?: (row: RefObject<HTMLDivElement | null>) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLDivElement>(null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a right click and the menu key open the menu that the "…" button opens for everyone
    <div
      ref={trigger}
      className={cx(f.row, open && f.open, className)}
      onContextMenu={(e) => {
        e.preventDefault();
        setOpen(true);
      }}
      onKeyDown={(e) => {
        if (isMenuKey(e)) {
          e.preventDefault();
          setOpen(true);
          return;
        }
        onKey?.(e);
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
          disabledKeys={items.filter((it) => it.disabled).map((it) => it.id)}
          onAction={(key) => onAction(String(key))}
          onClose={() => setOpen(false)}
        >
          {items.map((it) => (
            <MenuItem key={it.id} id={it.id} textValue={it.text} className={menu.item}>
              <FolderIcon name={it.icon} />
              {it.text}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
      {extra?.(trigger)}
    </div>
  );
}

/** The folder's name as a field, in its row: Enter renames, Escape or leaving with nothing changed cancels. */
function RenameField({
  folder,
  label,
  onDone,
}: {
  folder: Folder;
  label: string;
  onDone: (name: string | null) => void;
}) {
  const [value, setValue] = useState(folder.name);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    if (name !== null) {
      const error = folderNameError(name);
      if (error) {
        notify(error);
        return;
      }
    }
    done.current = true;
    onDone(name === null || name.trim() === folder.name ? null : name.trim());
  };
  return (
    <input
      // The field replaces the link the user was on: the focus has to land in it.
      // biome-ignore lint/a11y/noAutofocus: opened by the user's own "Renommer" or F2
      autoFocus
      className={f.rename}
      aria-label={t.folderActions.renameField(label)}
      value={value}
      maxLength={255}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(value)}
    />
  );
}

/**
 * A row moved by the keyboard is taken out of the page and put back by React, which drops the focus: it goes back
 * to the row once the column has re-rendered, unless the user has gone somewhere else meanwhile.
 */
export function keepFocus(el: HTMLElement, tries = 10) {
  setTimeout(() => {
    if (!el.isConnected) return;
    const at = document.activeElement;
    if (at === null || at === document.body) el.focus();
    if (tries > 1 && document.activeElement === el) keepFocus(el, tries - 1);
  }, 30);
}

/** "Monter" and "Descendre" of a row the user can reorder; null where the row cannot go further. */
export type Reorder = { up: (() => void) | null; down: (() => void) | null };

/**
 * One folder of an account in the left column (the tree in shell/MailNav.tsx indents its row). `reorder` adds "Monter" and "Descendre" to the menu, and Alt + arrow up or down on the row.
 */
export function FolderNavItem({
  folder,
  accountName,
  accountColor,
  reorder,
  ...nav
}: {
  folder: Folder;
  accountName?: string;
  accountColor?: string | undefined;
  reorder?: Reorder | undefined;
} & Omit<Extract<NavItemProps, { variant?: 'item' }>, 'children'>) {
  const label = folderLabel(folder);
  const role = folderRole(folder);
  const { isOver, dropProps } = useFolderDrop(folder.account_id, folder.path, label);
  const actions = useFolderActions(folder.account_id);
  const hiding = useHiddenFolders();
  const isHidden = hiding.isHidden(folder.account_id, folder.path);
  const favorites = useFavoriteFolders();
  const isFavorite = favorites.isFavorite(folder.account_id, folder.path);
  const folders = useFolders(folder.account_id, true);
  const accounts = useAccounts();
  const account = accounts.data?.find((a) => a.id === folder.account_id)?.name ?? accountName ?? '';
  const [pending, setPending] = useState<Pending | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [opening, setOpening] = useState(0);
  const a = t.folderActions;
  const own = role === 'other';
  const list = folders.data ?? [];
  const subfolders = subfolderCount(list, folder);

  const items: Item[] = [
    { id: 'create', text: a.newSubfolder, icon: 'newFolder' },
    ...(own
      ? [
          { id: 'rename', text: a.rename, icon: 'rename' as const },
          { id: 'move', text: a.move, icon: 'move' as const },
        ]
      : []),
    ...(reorder
      ? [
          { id: 'up', text: a.moveUp, icon: 'up' as const, disabled: !reorder.up },
          { id: 'down', text: a.moveDown, icon: 'down' as const, disabled: !reorder.down },
        ]
      : []),
    { id: 'read', text: a.markAllRead, icon: 'read', disabled: folder.unread_count === 0 },
    {
      id: 'favorite',
      text: isFavorite ? a.unfavorite : a.favorite,
      icon: isFavorite ? 'unfavorite' : 'favorite',
    },
    // The inbox is where mail lands: it cannot be hidden.
    ...(role === 'inbox'
      ? []
      : [
          {
            id: 'hide',
            text: isHidden ? a.unhide : a.hide,
            icon: isHidden ? ('show' as const) : ('hide' as const),
          },
        ]),
    ...(role === 'trash' || role === 'junk'
      ? [{ id: 'empty', text: a.empty(label), icon: 'empty' as const }]
      : []),
    ...(own ? [{ id: 'delete', text: a.delete, icon: 'delete' as const }] : []),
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
        onKey={(e) => {
          if (reorder && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            e.stopPropagation();
            const move = e.key === 'ArrowUp' ? reorder.up : reorder.down;
            if (move && e.target instanceof HTMLElement) {
              move();
              keepFocus(e.target);
            }
            return;
          }
          if (e.key !== 'F2' || !own || renaming) return;
          e.preventDefault();
          setRenaming(true);
        }}
        onAction={(id) => {
          if (id === 'create') open({ kind: 'create', parentPath: folder.path, parentLabel: label });
          else if (id === 'rename') setRenaming(true);
          else if (id === 'move') setMoving(true);
          else if (id === 'up') reorder?.up?.();
          else if (id === 'down') reorder?.down?.();
          else if (id === 'read') void actions.markAllRead(folder);
          else if (id === 'delete') open({ kind: 'delete' });
          else if (id === 'empty') open({ kind: 'empty' });
          else if (id === 'favorite') favorites.setFavorite(folder.account_id, folder.path, !isFavorite);
          else if (id === 'hide') hiding.setHidden(folder.account_id, folder.path, !isHidden);
        }}
        extra={(row) =>
          own ? (
            <FolderMovePopover
              folder={folder}
              accountName={account}
              triggerRef={row}
              isOpen={moving}
              onOpenChange={setMoving}
              onMove={(target, where) => void actions.move(folder, target, `« ${where} »`, list)}
            />
          ) : null
        }
      >
        <div className={f.drop} {...dropProps}>
          {renaming ? (
            <RenameField
              folder={folder}
              label={label}
              onDone={(name) => {
                setRenaming(false);
                if (name !== null) void actions.rename(folder, name);
              }}
            />
          ) : (
            <NavItem {...nav} aria-keyshortcuts={reorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}>
              {label}
              {accountName ? (
                <span className={f.account}>
                  {' '}
                  {accountColor ? <AccountDot color={accountColor} /> : '·'} {accountName}
                </span>
              ) : null}
            </NavItem>
          )}
        </div>
      </ActionsMenu>
      {pending?.kind === 'create' ? (
        <NameDialog
          key={opening}
          open
          title={a.newSubfolderTitle(pending.parentLabel ?? label)}
          hint={a.nestedHint}
          initial=""
          submit={a.createSubmit}
          onCancel={close}
          onSubmit={(name) => {
            close();
            void actions.create(name, folder.path);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={pending?.kind === 'delete'}
        title={a.deleteTitle(label)}
        body={a.deleteBody(label, folder.total_count ?? folder.cached_total_count ?? null, subfolders)}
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
  const qc = useQueryClient();
  const muted = useAccounts().data?.find((x) => x.id === accountId)?.notifications_muted === true;
  const [opening, setOpening] = useState(0);
  const [creating, setCreating] = useState(false);
  const a = t.folderActions;
  const setMuted = async (next: boolean) => {
    try {
      await api.call(route('accounts.update'), {
        params: { id: accountId },
        body: { notifications_muted: next },
      });
      notify(next ? a.done.notifyOff(accountName) : a.done.notifyOn(accountName), 'info');
    } catch {
      notify(a.errors.notify);
    }
    void qc.invalidateQueries({ queryKey: ['accounts.list'] });
  };
  return (
    <>
      <ActionsMenu
        label={a.accountMenu(accountName)}
        items={[
          { id: 'create', text: a.newFolder, icon: 'newFolder' },
          muted
            ? { id: 'notify', text: a.notifyOn, icon: 'notifyOn' }
            : { id: 'notify', text: a.notifyOff, icon: 'notifyOff' },
        ]}
        onAction={(id) => {
          if (id === 'notify') return void setMuted(!muted);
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
export const PROMOTIONS_PATH = '/mail/promotions';
export const NEWSLETTERS_PATH = '/mail/newsletters';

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
  // Asked once the first screen is drawn: the entry is for those who turned it on.
  const promotions = usePromotions(useFirstScreenDrawn()).data;
  const filing = promotions?.accounts.some((a) => a.mode === 'on');
  return (
    <>
      {filing || pathname === PROMOTIONS_PATH ? (
        <NavItem
          href={PROMOTIONS_PATH}
          icon={<IconPromotions />}
          isActive={pathname === PROMOTIONS_PATH}
          count={promotions?.unread || null}
          countLabel={t.unread}
        >
          {t.promotions.nav}
        </NavItem>
      ) : null}
      <NavItem href={NEWSLETTERS_PATH} icon={<IconNewsletters />} isActive={pathname === NEWSLETTERS_PATH}>
        {t.newsletters.nav}
      </NavItem>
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
