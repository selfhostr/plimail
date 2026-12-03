// Saved searches in the left column, under the mailboxes ("dossiers intelligents"): click one to run it, the
// menu renames or deletes it, and the number is how many unread messages it finds.
import { route } from '@plimail/client';
import { IconSearch, NavItem } from '@plimail/ui';
import { useQueries } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { Button, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { api } from '../app/api.ts';
import { t } from '../strings.ts';
import s from './Smart.module.css';
import { COUNT_LIMIT, countQuery } from './smart.ts';
import { type SavedSearch, useSavedSearchActions, useSavedSearches } from './store.ts';

export function SmartFolders() {
  const saved = useSavedSearches();
  const actions = useSavedSearchActions();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const current = useRouterState({ select: (st) => (st.location.search as { q?: string }).q });
  const counts = useQueries({
    queries: saved.map((x) => ({
      queryKey: ['search.messages', { smartCount: x.q }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(
          route('search.messages'),
          { query: { q: countQuery(x.q), limit: String(COUNT_LIMIT) } },
          { signal },
        ),
      staleTime: 60_000,
      retry: false,
    })),
  });
  const [renaming, setRenaming] = useState<string | null>(null);
  if (saved.length === 0) return null;

  return (
    <section aria-label={t.search.smart.title} className={s.group}>
      <h2 className={s.title}>{t.search.smart.title}</h2>
      {saved.map((x, i) =>
        renaming === x.id ? (
          <Rename key={x.id} item={x} rename={actions.rename} onDone={() => setRenaming(null)} />
        ) : (
          <div key={x.id} className={s.row}>
            <NavItem
              href={`/mail?${new URLSearchParams({ q: x.q })}`}
              icon={<IconSearch />}
              isActive={pathname === '/mail' && current === x.q}
              count={counts[i]?.data?.messages.length}
              countLabel={t.search.smart.count}
            >
              {x.name}
            </NavItem>
            <MenuTrigger>
              <Button className={s.more} aria-label={t.search.smart.actions(x.name)}>
                ⋯
              </Button>
              <Popover className={s.popover} placement="bottom end">
                <Menu
                  className={s.menu}
                  aria-label={t.search.smart.actions(x.name)}
                  onAction={(key) => {
                    if (key === 'rename') setRenaming(x.id);
                    else actions.remove(x.id);
                  }}
                >
                  <MenuItem id="rename" className={s.item}>
                    {t.search.smart.rename}
                  </MenuItem>
                  <MenuItem id="delete" className={s.item}>
                    {t.search.smart.delete}
                  </MenuItem>
                </Menu>
              </Popover>
            </MenuTrigger>
          </div>
        ),
      )}
    </section>
  );
}

function Rename({
  item,
  rename,
  onDone,
}: {
  item: SavedSearch;
  rename: (id: string, name: string) => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(item.name);
  return (
    <form
      className={s.rename}
      onSubmit={(e) => {
        e.preventDefault();
        rename(item.id, name);
        onDone();
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the field replaces the row the user just asked to rename
        autoFocus
        className={s.input}
        aria-label={t.search.smart.newName}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onDone();
          }
        }}
        onBlur={onDone}
      />
    </form>
  );
}
