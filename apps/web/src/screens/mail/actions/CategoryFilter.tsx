// The category filter of the list: a button beside the search field, a menu of the five categories.
import { IconButton } from '@plimail/ui';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import p from '../Popover.module.css';
import { CATEGORY_IDS, categoryColor } from './categories.ts';
import x from './Extra.module.css';
import { xt } from './strings.ts';

function IconTag() {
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
      <path d="M3 12V4h8l10 10-8 8z" />
      <circle cx="7.5" cy="8.5" r="1" />
    </svg>
  );
}

export function CategoryFilter({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (category: string | undefined) => void;
}) {
  const label = value ? xt.filterActive(xt.categories[value] ?? value) : xt.filter;
  return (
    <MenuTrigger>
      <IconButton aria-label={label} icon={<IconTag />} data-active={value ? '' : undefined} />
      <Popover placement="bottom end" className={p.popover}>
        <Menu
          className={p.menu}
          aria-label={xt.filter}
          selectionMode="single"
          selectedKeys={[value ?? 'all']}
          onAction={(key) => onChange(key === 'all' ? undefined : String(key))}
        >
          <MenuItem id="all" className={p.item}>
            {xt.filterAll}
          </MenuItem>
          {CATEGORY_IDS.map((c) => (
            <MenuItem key={c} id={c} className={p.item} textValue={xt.categories[c]}>
              <span className={x.dot} style={{ color: categoryColor[c] }} aria-hidden="true" />
              {xt.categories[c]}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
