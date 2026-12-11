// The name or address of a person in the reading header. A click opens a small menu (copy the address, write to
// it); the full address is its title. The text itself stays selectable: the browser's own copy works too.
import type { ReactNode } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover, Pressable } from 'react-aria-components';
import { openMailto } from '../../compose/mailto.ts';
import { notify } from '../Notices.tsx';
import p from '../Popover.module.css';
import a from './AddressMenu.module.css';
import { am } from './strings.ts';

export type Person = { label: string; email: string };

export async function copyAddress(email: string) {
  try {
    await navigator.clipboard.writeText(email);
    notify(am.copied, 'info');
  } catch {
    notify(am.copyFailed);
  }
}

export function AddressMenu({
  email,
  label,
  className,
  children,
  ...data
}: {
  email: string;
  label: string;
  className?: string;
  children?: ReactNode;
  [attr: `data-${string}`]: string | undefined;
}) {
  return (
    <MenuTrigger>
      <Pressable>
        <button
          type="button"
          className={`${a.trigger} ${className ?? ''}`}
          aria-label={`${label}, ${am.menu(email)}`}
          // The address as the title: a name alone shows who it is on hover.
          title={email}
          {...data}
        >
          {children ?? label}
        </button>
      </Pressable>
      <Popover placement="bottom start" className={p.popover}>
        <Menu className={p.menu} aria-label={am.menu(email)}>
          <MenuItem className={p.item} textValue={am.copy} onAction={() => void copyAddress(email)}>
            {am.copy}
          </MenuItem>
          <MenuItem className={p.item} textValue={am.write} onAction={() => openMailto(`mailto:${email}`)}>
            {am.write}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
