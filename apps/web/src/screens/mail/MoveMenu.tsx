// "Déplacer vers": the folders of one account, filtered as you type, in a menu shaped like the mockup's AI
// menu (a field on top, then the choices). A move never crosses accounts.
import { type RefObject, useState } from 'react';
import { Autocomplete, Input, Menu, MenuItem, Popover, SearchField, useFilter } from 'react-aria-components';
import { useFolders } from '../../app/api.ts';
import { folderLabel, sidebarFolders } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import p from './Popover.module.css';

export type MoveTarget = { path: string; label: string };

export function MovePopover({
  accountId,
  currentFolders,
  triggerRef,
  isOpen,
  onOpenChange,
  onMove,
}: {
  accountId: string;
  /** Where the messages are now: not offered. */
  currentFolders: readonly string[];
  triggerRef: RefObject<Element | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (target: MoveTarget) => void;
}) {
  const folders = useFolders(accountId, isOpen);
  const { contains } = useFilter({ sensitivity: 'base' });
  const [filter, setFilter] = useState('');
  const choices = sidebarFolders(folders.data ?? [])
    .filter((f) => !currentFolders.includes(f.path))
    .map((f) => ({ id: f.path, label: folderLabel(f), path: f.path }));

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
      aria-label={t.move.menu}
    >
      <Autocomplete inputValue={filter} onInputChange={setFilter} filter={contains}>
        <SearchField aria-label={t.move.filter} className={p.filter} autoFocus>
          <Input className={p.filterInput} placeholder={t.move.filterPlaceholder} />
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
            aria-label={t.move.menu}
            className={p.menu}
            items={choices}
            renderEmptyState={() => <p className={p.empty}>{t.move.none}</p>}
            onAction={(key) => {
              const choice = choices.find((c) => c.id === key);
              if (!choice) return;
              onOpenChange(false);
              setFilter('');
              onMove({ path: choice.path, label: choice.label });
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
