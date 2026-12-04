// "Écrire" in the left column: the button opens the floating window, its chevron offers the window of its own.
import { Button, IconChevronDown, IconCompose } from '@plimail/ui';
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { IconPopOut } from './icons.tsx';
import n from './NewButton.module.css';
import { openCompose } from './store.ts';

/** The address of the page that is Écrire alone in a browser window, empty. */
export const NEW_WINDOW_URL = '/compose?new=1';

export function openNewWindow(): boolean {
  return window.open(NEW_WINDOW_URL, '_blank', 'popup=yes,width=820,height=860') !== null;
}

export function NewButton({ className }: { className?: string }) {
  return (
    <div className={[n.split, className].filter(Boolean).join(' ')}>
      <Button
        variant="primary"
        icon={<IconCompose />}
        className={n.main}
        onPress={() => openCompose({ mode: 'new' })}
      >
        {t.compose}
      </Button>
      <MenuTrigger>
        <AriaButton className={n.more} aria-label={t.composer.composeMenu}>
          <IconChevronDown />
        </AriaButton>
        <Popover placement="bottom end" offset={6} className={s.popover}>
          <Menu
            className={s.menu}
            aria-label={t.composer.composeMenu}
            onAction={() => {
              openNewWindow();
            }}
          >
            <MenuItem className={`${s.menuItem} ${s.popItem}`} id="window" textValue={t.composer.newInWindow}>
              <IconPopOut />
              {t.composer.newInWindow}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
    </div>
  );
}
