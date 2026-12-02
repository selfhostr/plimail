import { NavItem } from '@plimail/ui';
import { useMe } from '../app/api.ts';
import { Icon } from '../settings/sections.tsx';
import s from './Admin.module.css';
import { ad } from './strings.ts';

/**
 * « Administration » under the sections of Réglages, which the profile opens: only for an admin. The route
 * checks the role again, and the server on every admin call.
 */
export function AdminLink() {
  const isAdmin = useMe().data?.user.isAdmin === true;
  if (!isAdmin) return null;
  return (
    <div className={s.adminLink}>
      <NavItem href="/admin" icon={<Icon d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4" />}>
        {ad.title}
      </NavItem>
    </div>
  );
}
