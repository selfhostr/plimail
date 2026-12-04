// "Déplacer vers…" of a folder's menu: the keyboard's way to do what dragging a folder does. The account's
// folders that can take it, filtered as you type, and the top of the account first.
import type { RefObject } from 'react';
import { useState } from 'react';
import { Autocomplete, Input, Menu, MenuItem, Popover, SearchField, useFilter } from 'react-aria-components';
import { type Folder, useFolders } from '../../app/api.ts';
import { folderLabel } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import { type MoveTarget, moveCheck } from './folderMove.ts';
import p from './Popover.module.css';

const ROOT = '\u0000root';

/** "Archives / 2026": each level, special folders under their French name. */
export function folderTrail(list: Folder[], folder: Folder): string {
  const d = folder.delimiter;
  if (!d) return folderLabel(folder);
  const parts = folder.path.split(d);
  return parts
    .map((_, i) => {
      const path = parts.slice(0, i + 1).join(d);
      const known = list.find((f) => f.path === path);
      return known ? folderLabel(known) : (parts[i] ?? '');
    })
    .join(' / ');
}

export function FolderMovePopover({
  folder,
  accountName,
  triggerRef,
  isOpen,
  onOpenChange,
  onMove,
}: {
  folder: Folder;
  accountName: string;
  triggerRef: RefObject<Element | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (target: MoveTarget, where: string) => void;
}) {
  const folders = useFolders(folder.account_id, isOpen);
  const { contains } = useFilter({ sensitivity: 'base' });
  const [filter, setFilter] = useState('');
  const list = folders.data ?? [];
  const choices = [
    ...(moveCheck(list, folder, null) === 'ok'
      ? [{ id: ROOT, label: t.folderActions.moveRoot(accountName), target: null as MoveTarget }]
      : []),
    ...[...list]
      .sort((a, b) => a.path.localeCompare(b.path))
      .filter((f) => moveCheck(list, folder, f.path) === 'ok')
      .map((f) => ({ id: f.path, label: folderTrail(list, f), target: f.path as MoveTarget })),
  ];
  const title = t.folderActions.moveMenu(folderLabel(folder));

  return (
    <Popover
      triggerRef={triggerRef}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) setFilter('');
        onOpenChange(open);
      }}
      placement="bottom end"
      className={p.popover}
      aria-label={title}
    >
      <Autocomplete inputValue={filter} onInputChange={setFilter} filter={contains}>
        <SearchField aria-label={t.folderActions.moveFilter} className={p.filter} autoFocus>
          <Input className={p.filterInput} placeholder={t.folderActions.moveFilter} />
        </SearchField>
        {folders.isPending ? (
          <p role="status" className={p.empty}>
            {t.loading}
          </p>
        ) : folders.isError ? (
          <p role="alert" className={p.empty}>
            {t.foldersError}
          </p>
        ) : (
          <Menu
            aria-label={title}
            className={p.menu}
            items={choices}
            renderEmptyState={() => <p className={p.empty}>{t.folderActions.moveNone}</p>}
            onAction={(key) => {
              const choice = choices.find((c) => c.id === key);
              if (!choice) return;
              onOpenChange(false);
              setFilter('');
              onMove(choice.target, choice.label);
            }}
          >
            {(c) => (
              <MenuItem id={c.id} textValue={c.label} className={p.item}>
                {c.label}
              </MenuItem>
            )}
          </Menu>
        )}
      </Autocomplete>
    </Popover>
  );
}
