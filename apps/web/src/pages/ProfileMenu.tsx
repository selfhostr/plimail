// The profile at the foot of the left column opens a small menu: Réglages, Aide, À propos, Quoi de neuf, then
// the other users signed in on this browser (shell/AccountSwitcher.tsx).
import { useNavigate } from '@tanstack/react-router';
import { Button, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { adminTitle } from '../admin/sections.ts';
import { useMe } from '../app/api.ts';
import { showLayer } from '../palette/openState.ts';
import { ACCOUNT_KEY, AccountSection } from '../shell/AccountSwitcher.tsx';
import s from './ProfileMenu.module.css';
import { p } from './strings.ts';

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
  const isAdmin = useMe().data?.user.isAdmin === true;
  const go = (to: string) => void navigate({ to } as never);
  return (
    <MenuTrigger>
      <Button className={className}>
        <span aria-hidden="true" className={avatarClass}>
          {name.charAt(0).toUpperCase()}
        </span>
        <span className={nameClass}>{name}</span>
        <span className="sr-only">{label}</span>
      </Button>
      <Popover placement="top start" className={s.popover}>
        <Menu
          aria-label={p.menu.label}
          className={s.menu}
          onAction={(key) => {
            // The account switcher's items run their own action.
            if (String(key).startsWith(ACCOUNT_KEY)) return;
            if (key === 'news') showLayer('whatsnew');
            else go(`/${key}`);
          }}
        >
          <MenuItem id="settings" className={s.item}>
            {p.menu.settings}
          </MenuItem>
          <MenuItem id="help" className={s.item}>
            {p.menu.help}
          </MenuItem>
          <MenuItem id="about" className={s.item}>
            {p.menu.about}
          </MenuItem>
          {isAdmin && (
            <MenuItem id="admin" className={s.item}>
              {adminTitle}
            </MenuItem>
          )}
          <MenuItem id="news" className={s.item}>
            {p.menu.news}
          </MenuItem>
          {/* Several users on this browser: switch, add. "Se déconnecter" goes right below. */}
          <AccountSection itemClass={s.item} />
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
