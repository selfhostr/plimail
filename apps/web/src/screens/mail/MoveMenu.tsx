// "Déplacer vers": the folders of every account, grouped by account (the messages' own account first), filtered
// as you type, in a menu shaped like the mockup's AI menu (a field on top, then the choices). A folder of another
// account is a move across accounts (crossMove/).
import { useQueries } from '@tanstack/react-query';
import { type RefObject, useState } from 'react';
import {
  Autocomplete,
  Header,
  Input,
  Menu,
  MenuItem,
  MenuSection,
  Popover,
  SearchField,
  useFilter,
} from 'react-aria-components';
import { AccountDot } from '../../accounts/AccountDot.tsx';
import { sortAccounts } from '../../accounts/order.ts';
import { accountColor } from '../../accounts/palette.ts';
import { useAccounts } from '../../app/api.ts';
import { folderLabel, sidebarFolders } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import type { MoveTarget } from './crossMove/crossMove.ts';
import p from './Popover.module.css';
import { foldersQuery } from './queries.ts';

export type { MoveTarget };

type Choice = MoveTarget & { id: string };
type Group = { accountId: string; name: string; color: string; choices: Choice[] };

/** The accounts a move can go to, the messages' own first, then the left column's order; disabled ones left out. */
export function moveAccounts<
  A extends { id: string; name: string; sort_order: number | null; enabled?: boolean | null },
>(list: readonly A[], first: string): A[] {
  const usable = sortAccounts(list.filter((a) => a.enabled !== false));
  return [...usable.filter((a) => a.id === first), ...usable.filter((a) => a.id !== first)];
}

export function MovePopover({
  accountId,
  current,
  triggerRef,
  isOpen,
  onOpenChange,
  onMove,
}: {
  /** The account listed first: the messages' own. */
  accountId: string;
  /** Where the messages are now: not offered. */
  current: ReadonlyArray<{ accountId: string; folder: string }>;
  triggerRef: RefObject<Element | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (target: MoveTarget) => void;
}) {
  const accounts = useAccounts();
  const listed = moveAccounts(accounts.data ?? [], accountId);
  // Until the accounts are known, the messages' own account alone.
  const shown: Array<{ id: string; name: string; color?: string | null }> =
    listed.length > 0 ? listed : [{ id: accountId, name: '' }];
  const folders = useQueries({
    queries: shown.map((a) => ({ ...foldersQuery(a.id), enabled: isOpen })),
  });
  const { contains } = useFilter({ sensitivity: 'base' });
  const [filter, setFilter] = useState('');
  const groups: Group[] = shown.flatMap((a, i) => {
    const data = folders[i]?.data;
    if (!data) return [];
    const choices = sidebarFolders(data)
      .filter((f) => !current.some((c) => c.accountId === a.id && c.folder === f.path))
      .map((f) => ({ id: `${a.id}\u0000${f.path}`, accountId: a.id, path: f.path, label: folderLabel(f) }));
    return [{ accountId: a.id, name: a.name, color: accountColor(a), choices }];
  });
  const choices = groups.flatMap((g) => g.choices);
  const pending = folders[0]?.isPending ?? true;
  const failed = groups.length === 0 && folders.every((q) => q.isError);
  const single = groups.length === 1;

  const item = (c: Choice) => (
    <MenuItem key={c.id} id={c.id} textValue={c.label} className={p.item}>
      {c.label}
    </MenuItem>
  );

  return (
    <Popover
      triggerRef={triggerRef}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) setFilter('');
        onOpenChange(open);
      }}
      placement="bottom end"
      // The popover scrolls, not the menu: the folders of every account run past its height, and the field on top
      // (its focus drives the menu) is what makes the scrolling part reachable from the keyboard.
      className={`${p.popover} ${p.scrolls}`}
      aria-label={t.move.menu}
    >
      <Autocomplete inputValue={filter} onInputChange={setFilter} filter={contains}>
        <div className={p.stickyFilter}>
          <SearchField aria-label={t.move.filter} className={p.filter} autoFocus>
            <Input className={p.filterInput} placeholder={t.move.filterPlaceholder} />
          </SearchField>
        </div>
        {pending ? (
          <p role="status" className={p.empty}>
            {t.loading}
          </p>
        ) : failed ? (
          <p role="alert" className={p.empty}>
            {t.foldersError}
          </p>
        ) : (
          <Menu
            aria-label={t.move.menu}
            className={`${p.menu} ${p.unbounded}`}
            renderEmptyState={() => <p className={p.empty}>{t.move.none}</p>}
            onAction={(key) => {
              const choice = choices.find((c) => c.id === key);
              if (!choice) return;
              onOpenChange(false);
              setFilter('');
              onMove({ accountId: choice.accountId, path: choice.path, label: choice.label });
            }}
          >
            {single
              ? groups[0]?.choices.map(item)
              : groups.map((g) => (
                  <MenuSection key={g.accountId} id={g.accountId} className={p.section}>
                    <Header className={p.sectionHeader}>
                      <AccountDot color={g.color} />
                      <span className={p.sectionName}>{g.name}</span>
                    </Header>
                    {g.choices.map(item)}
                  </MenuSection>
                ))}
          </Menu>
        )}
      </Autocomplete>
    </Popover>
  );
}
