// The profile at the foot of the left column opens a small menu: Réglages, Aide, then the account section
// (the other users signed in on this browser, shell/AccountSwitcher.tsx, then Se déconnecter). About and
// What's new live in Réglages > Système.

import { IconSettings } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import { Button, Menu, MenuItem, MenuSection, MenuTrigger, Popover, Separator } from 'react-aria-components';
import { useSignOut } from '../screens/auth/queries.ts';
import { ACCOUNT_KEY, AccountSection } from '../shell/AccountSwitcher.tsx';
import { IconHelp, IconLogout } from './icons.tsx';
import s2 from './ProfileMenu.module.css';
import { p } from './strings.ts';

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

export function ProfileMenu({
  name,
  label,
  className,
  avatarClass,
  nameClass,
}: {
  name: string;
  label: string;
  className?: string | undefined;
  avatarClass?: string | undefined;
  nameClass?: string | undefined;
}) {
  const navigate = useNavigate();
  const signOut = useSignOut();
  const go = (to: string) => void navigate({ to } as never);
  return (
    <MenuTrigger>
      {/* The initial and the name; the column's stylesheet cuts the name with … when it is narrow, and hides it
          when it is very narrow. The accessible name always has it. */}
      <Button className={className}>
        {/* The name comes from this text, not from an aria-label: the label would have to contain the visible
            initial and name (axe label-content-name-mismatch). */}
        <span style={VISUALLY_HIDDEN}>{name ? `${name} ${label}` : label}</span>
        <span aria-hidden="true" className={avatarClass} title={name}>
          {name.charAt(0).toUpperCase()}
        </span>
        {name ? (
          <span aria-hidden="true" className={nameClass}>
            {name}
          </span>
        ) : null}
      </Button>
      <Popover placement="top start" className={s2.popover}>
        <Menu
          aria-label={p.menu.label}
          className={s2.menu}
          onAction={(key) => {
            // The account switcher's items run their own action.
            if (String(key).startsWith(ACCOUNT_KEY)) return;
            if (key === 'logout') void signOut();
            else go(`/${key}`);
          }}
        >
          <MenuItem id="settings" className={s2.item}>
            <IconSettings className={s2.icon} />
            {p.menu.settings}
          </MenuItem>
          <MenuItem id="help" className={s2.item}>
            <IconHelp className={s2.icon} />
            {p.menu.help}
          </MenuItem>
          <Separator className={s2.separator} />
          {/* Several users on this browser: switch, add; then "Se déconnecter". */}
          <AccountSection itemClass={s2.item} iconClass={s2.icon} />
          <MenuSection aria-label={p.menu.account} className={s2.section}>
            <MenuItem id="logout" className={s2.item}>
              <IconLogout className={s2.icon} />
              {p.menu.logout}
            </MenuItem>
          </MenuSection>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
