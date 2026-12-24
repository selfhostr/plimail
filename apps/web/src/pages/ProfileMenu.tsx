// The profile (the round avatar at the foot of the rail) opens a small menu to its right: the name, Contacts, Réglages,
// Se déconnecter, then the theme switch. About and What's new live in Réglages > Système.

import { IconContacts, IconSettings } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import {
  Button,
  DialogTrigger,
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
} from 'react-aria-components';
import { avatarStyle } from '../avatarStyle.ts';
import { useSignOut } from '../screens/auth/queries.ts';
import { Frame } from '../screens/chat/decorations/Decoration.tsx';
import p from '../screens/mail/Popover.module.css';
import { IconLogout } from './icons.tsx';
import w from './ProfileMenu.module.css';
import { p as ps } from './strings.ts';
import { ThemeMenuSection } from './ThemeSwitch.tsx';

/**
 * From the avatar (30 px, centred in the 48 px rail) to 8 px past the rail's edge: the menu opens over the column,
 * not against the avatar.
 */
const RAIL_GAP = 17;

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
  avatar,
  userId,
  color,
  panel,
  panelClass,
  open,
  onOpenChange: setOpen,
}: {
  name: string;
  label: string;
  className?: string | undefined;
  avatarClass?: string | undefined;
  /** In place of the initial (the chat photo with its status). Decorative: the name is said by the button. */
  avatar?: ReactNode;
  /** Whose avatar it is: the decoration they wear is drawn around it, in the Messagerie only (with the chat photo). */
  userId?: string | undefined;
  /** The colour of the avatar when it is the initial (`avatarColor` of the user). */
  color?: number | undefined;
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
      {/* The round avatar alone: the name is said by the button, not drawn. */}
      <Button className={className}>
        {/* The name comes from this text, not from an aria-label: the label would have to contain the visible
            initial (axe label-content-name-mismatch). */}
        <span style={VISUALLY_HIDDEN}>{name ? `${name} ${label}` : label}</span>
        <Frame userId={avatar ? userId : null} size={30}>
          {avatar ? (
            <span aria-hidden="true" className={avatarClass} data-photo="" title={name}>
              {avatar}
            </span>
          ) : (
            <span aria-hidden="true" className={avatarClass} title={name} style={avatarStyle(color)}>
              {name.charAt(0).toUpperCase()}
            </span>
          )}
        </Frame>
      </Button>
    </>
  );
  if (panel)
    return (
      <DialogTrigger isOpen={open} onOpenChange={setOpen}>
        {trigger}
        {/* The popover is itself the dialog (named by the button), so that what it holds, its dismiss buttons
            included, is inside one landmark for the screen readers. */}
        <Popover placement="right bottom" offset={RAIL_GAP} className={panelClass}>
          {panel(() => setOpen(false))}
        </Popover>
      </DialogTrigger>
    );
  return (
    <MenuTrigger isOpen={open} onOpenChange={setOpen}>
      {trigger}
      <Popover placement="right bottom" offset={RAIL_GAP} className={w.popover}>
        <Menu
          aria-label={ps.menu.label}
          className={p.menu}
          onAction={(key) => {
            if (key === 'logout') void signOut();
            else if (key === 'settings' || key === 'contacts') go(`/${key}`);
          }}
        >
          <MenuSection aria-label={name ? undefined : ps.menu.label}>
            {name ? <Header className={w.name}>{name}</Header> : null}
            <MenuItem id="contacts" className={p.item}>
              <IconContacts />
              {ps.menu.contacts}
            </MenuItem>
            <MenuItem id="settings" className={p.item}>
              <IconSettings />
              {ps.menu.settings}
            </MenuItem>
          </MenuSection>
          <MenuSection aria-label={ps.menu.account}>
            <MenuItem id="logout" className={`${p.item} ${p.itemDanger}`}>
              <IconLogout />
              {ps.menu.logout}
            </MenuItem>
          </MenuSection>
          <ThemeMenuSection />
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
