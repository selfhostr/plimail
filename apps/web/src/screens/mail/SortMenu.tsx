// The list's sort button: a menu beside « Synchroniser maintenant », the order kept per folder with the
// preferences. The mark on the button shows when the folder is not in its default order.
import { IconButton } from '@plimail/ui';
import { Menu, MenuItem, MenuSection, MenuTrigger, Popover, Separator } from 'react-aria-components';
import { usePatchPreferences } from '../../settings/prefs.ts';
import { t } from '../../strings.ts';
import {
  isDefaultOrder,
  type ListOrder,
  orderOf,
  pickField,
  type SortField,
  sortFields,
  sortKey,
  withOrder,
} from './listSort.ts';
import p from './Popover.module.css';
import { usePreferences } from './queries.ts';

const st = t.sort;

function IconSort() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />
    </svg>
  );
}

function Check() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ marginLeft: 'auto' }}
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function summary(order: ListOrder): string {
  const field = st[order.sort];
  const dir =
    order.sort === 'date'
      ? order.dir === 'desc'
        ? st.newest
        : st.oldest
      : order.dir === 'asc'
        ? st.aToZ
        : st.zToA;
  return [`${field}, ${dir}`, order.starredFirst ? st.starredFirst : ''].filter(Boolean).join(' · ');
}

export function SortMenu({
  scope,
  onSelectAll,
  onMarkAllRead,
}: {
  scope: { accountId?: string; folder: string };
  onSelectAll: () => void;
  onMarkAllRead: () => void;
}) {
  const prefs = usePreferences();
  const patch = usePatchPreferences();
  const order = orderOf(prefs.data?.listSort, scope);
  const key = sortKey(scope);
  const save = (next: ListOrder) => patch.mutate({ listSort: withOrder(prefs.data?.listSort, key, next) });
  const custom = !isDefaultOrder(order);
  const dirs =
    order.sort === 'date'
      ? ([
          ['desc', st.newest],
          ['asc', st.oldest],
        ] as const)
      : ([
          ['asc', st.aToZ],
          ['desc', st.zToA],
        ] as const);
  return (
    <MenuTrigger>
      <IconButton
        aria-label={custom ? st.active(summary(order)) : st.button}
        icon={<IconSort />}
        data-active={custom ? '' : undefined}
      />
      <Popover placement="bottom end" className={p.popover}>
        <Menu className={p.menu} aria-label={st.button}>
          <MenuSection
            aria-label={st.by}
            selectionMode="single"
            selectedKeys={[order.sort]}
            onSelectionChange={(keys) => {
              const picked = [...keys][0] as SortField | undefined;
              if (picked) save(pickField(order, picked));
            }}
          >
            {sortFields.map((f) => (
              <MenuItem key={f} id={f} className={p.item} textValue={st[f]}>
                {({ isSelected }) => (
                  <>
                    {st[f]}
                    {isSelected && <Check />}
                  </>
                )}
              </MenuItem>
            ))}
          </MenuSection>
          <Separator className={p.separator} />
          <MenuSection
            aria-label={st.order}
            selectionMode="single"
            selectedKeys={[order.dir]}
            onSelectionChange={(keys) => {
              const picked = [...keys][0] as 'asc' | 'desc' | undefined;
              if (picked) save({ ...order, dir: picked });
            }}
          >
            {dirs.map(([dir, label]) => (
              <MenuItem key={dir} id={dir} className={p.item} textValue={label}>
                {({ isSelected }) => (
                  <>
                    {label}
                    {isSelected && <Check />}
                  </>
                )}
              </MenuItem>
            ))}
          </MenuSection>
          <Separator className={p.separator} />
          <MenuItem
            id="starred"
            className={p.item}
            textValue={st.starredFirst}
            onAction={() => save({ ...order, starredFirst: !order.starredFirst })}
          >
            {st.starredFirst}
            {order.starredFirst && <Check />}
          </MenuItem>
          {custom && (
            <MenuItem
              id="reset"
              className={p.item}
              onAction={() => save({ sort: 'date', dir: 'desc', starredFirst: false })}
            >
              {st.reset}
            </MenuItem>
          )}
          <Separator className={p.separator} />
          <MenuItem id="selectAll" className={p.item} onAction={onSelectAll}>
            {st.selectAll}
          </MenuItem>
          <MenuItem id="markAllRead" className={p.item} onAction={onMarkAllRead}>
            {st.markAllRead}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
