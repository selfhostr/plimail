import { IconChevronLeft, NavItem } from '@plimail/ui';
import { useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Icon } from '../settings/sections.tsx';
import s from '../shell/Shell.module.css';
import { t } from '../strings.ts';
import { type AdminSectionId, ad, adminSectionIds } from './strings.ts';

const icons: Record<AdminSectionId, ReactNode> = {
  users: (
    <Icon d="M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.3 2.2 4 5" />
  ),
  signup: <Icon d="M15 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM8 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5M5 8v6M2 11h6" />,
  backup: <Icon d="M12 3v12M7 10l5 5 5-5M4 19h16" />,
  ai: (
    <Icon d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />
  ),
  email: <Icon d="M3 6h18v12H3zM3 7l9 7 9-7" />,
  health: <Icon d="M3 12h4l3-7 4 14 3-7h4" />,
  audit: <Icon d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7" />,
};

/** The left column of the administration: back to Réglages (where its link is), then the sections. */
export function AdminNav() {
  const { section } = useParams({ strict: false });
  return (
    <>
      <NavItem
        href="/settings"
        icon={<IconChevronLeft />}
        className={s.back}
        aria-label={`${t.back} : ${ad.title}`}
      >
        {ad.title}
      </NavItem>
      <nav aria-label={ad.nav} className={s.nav}>
        {adminSectionIds.map((id) => (
          <NavItem key={id} href={`/admin/${id}`} icon={icons[id]} isActive={section === id}>
            {ad.sections[id]}
          </NavItem>
        ))}
      </nav>
    </>
  );
}
