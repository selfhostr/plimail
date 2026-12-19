// The profile at the foot of the left column opens a small menu: Réglages, Contacts, Aide, then Se déconnecter.
// About and What's new live in Réglages > Système.

import { IconContacts, IconSettings } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import {
  Button,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Separator,
} from 'react-aria-components';
import { useSignOut } from '../screens/auth/queries.ts';
import p from '../screens/mail/Popover.module.css';
import { IconHelp, IconLogout } from './icons.tsx';
import { p as ps } from './strings.ts';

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
  avatar,
  panel,
  panelClass,
  open,
  onOpenChange: setOpen,
}: {
  name: string;
  label: string;
  className?: string | undefined;
  avatarClass?: string | undefined;
  nameClass?: string | undefined;
  /** In place of the initial (the chat photo with its status). Decorative: the name is said by the button. */
  avatar?: ReactNode;
  /** The whole popover, in place of the plain menu: a user in an organisation has their profile in it (chat/ProfileMenuPanel.tsx). */
  panel?: (close: () => void) => ReactNode;
  panelClass?: string | undefined;
  /**
   * Whether the menu is open, kept by the caller when the menu is swapped for another while it is open (the
   * plain menu stands in until the chat's loads: a click in between would otherwise lose its menu).
   */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const signOut = useSignOut();
  const go = (to: string) => void navigate({ to } as never);
  const trigger = (
    <>
      {/* The initial and the name; the column's stylesheet cuts the name with … when it is narrow, and hides it
          when it is very narrow. The accessible name always has it. */}
      <Button className={className}>
        {/* The name comes from this text, not from an aria-label: the label would have to contain the visible
            initial and name (axe label-content-name-mismatch). */}
        <span style={VISUALLY_HIDDEN}>{name ? `${name} ${label}` : label}</span>
        {avatar ? (
          <span aria-hidden="true" className={avatarClass} data-photo="" title={name}>
            {avatar}
          </span>
        ) : (
          <span aria-hidden="true" className={avatarClass} title={name}>
            {name.charAt(0).toUpperCase()}
          </span>
        )}
        {name ? (
          <span aria-hidden="true" className={nameClass}>
            {name}
          </span>
        ) : null}
      </Button>
    </>
  );
  if (panel)
    return (
      <DialogTrigger isOpen={open} onOpenChange={setOpen}>
        {trigger}
        {/* The popover is itself the dialog (named by the button), so that what it holds, its dismiss buttons
            included, is inside one landmark for the screen readers. */}
        <Popover placement="top start" className={panelClass}>
          {panel(() => setOpen(false))}
        </Popover>
      </DialogTrigger>
    );
  return (
    <MenuTrigger isOpen={open} onOpenChange={setOpen}>
      {trigger}
      <Popover placement="top start" className={p.popover}>
        <Menu
          aria-label={ps.menu.label}
          className={p.menu}
          onAction={(key) => {
            if (key === 'logout') void signOut();
            else if (key === 'settings' || key === 'contacts' || key === 'help') go(`/${key}`);
          }}
        >
          <MenuItem id="settings" className={p.item}>
            <IconSettings />
            {ps.menu.settings}
          </MenuItem>
          <MenuItem id="contacts" className={p.item}>
            <IconContacts />
            {ps.menu.contacts}
          </MenuItem>
          <MenuItem id="help" className={p.item}>
            <IconHelp />
            {ps.menu.help}
          </MenuItem>
          <Separator className={p.separator} />
          <MenuSection aria-label={ps.menu.account}>
            <MenuItem id="logout" className={`${p.item} ${p.itemDanger}`}>
              <IconLogout />
              {ps.menu.logout}
            </MenuItem>
          </MenuSection>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
