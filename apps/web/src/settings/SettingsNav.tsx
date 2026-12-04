import { IconChevronLeft, NavItem } from '@plimail/ui';
import { useParams } from '@tanstack/react-router';
import s from '../shell/Shell.module.css';
import { t } from '../strings.ts';
import { StatusNavItem } from '../syncstatus/StatusNavItem.tsx';
import { resolveSection, sectionIcon, sectionIds, sectionName } from './sections.tsx';

/** The left column of the settings page: back to the app, then the sections. */
export function SettingsNav() {
  const { section } = useParams({ strict: false });
  const current = section ? resolveSection(section)?.tab : undefined;
  return (
    <>
      <NavItem
        href="/mail"
        icon={<IconChevronLeft />}
        className={s.back}
        aria-label={`${t.back} : ${t.settings}`}
      >
        {t.settings}
      </NavItem>
      <nav aria-label={t.settingsPage.nav} className={s.nav}>
        {sectionIds.map((id) => (
          <NavItem key={id} href={`/settings/${id}`} icon={sectionIcon(id)} isActive={current === id}>
            {sectionName(id)}
          </NavItem>
        ))}
        <StatusNavItem />
      </nav>
    </>
  );
}
