// The category filter, inside the search field: a tag button that opens the five categories, and once one is
// chosen a chip that says so and removes it.
import { IconClose } from '@plimail/ui';
import { Button, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { CATEGORY_IDS, categoryColor } from '../screens/mail/actions/categories.ts';
import x from '../screens/mail/actions/Extra.module.css';
import { xt } from '../screens/mail/actions/strings.ts';
import p from '../screens/mail/Popover.module.css';
import { t } from '../strings.ts';
import { IconTag } from './icons.tsx';
import s from './Search.module.css';

export function CategoryChip({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (category: string | undefined) => void;
}) {
  const name = value ? (xt.categories[value] ?? value) : '';
  return (
    <>
      {value && (
        <Button
          className={s.catChip}
          aria-label={t.search.filters.removeCategory}
          onPress={() => onChange(undefined)}
        >
          <span>{name}</span>
          <IconClose size="sm" />
        </Button>
      )}
      <MenuTrigger>
        <Button
          className={s.toggle}
          aria-label={value ? t.search.filters.categoryActive(name) : t.search.filters.category}
        >
          <IconTag />
        </Button>
        <Popover placement="bottom end" className={p.popover}>
          <Menu
            className={p.menu}
            aria-label={t.search.filters.category}
            selectionMode="single"
            selectedKeys={[value ?? 'all']}
            onAction={(key) => onChange(key === 'all' ? undefined : String(key))}
          >
            <MenuItem id="all" className={p.item}>
              {t.search.filters.allCategories}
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
    </>
  );
}
