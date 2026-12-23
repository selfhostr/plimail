import { IconSearch, NavItem } from '@plimail/ui';
import { type ReactNode, useId, useMemo } from 'react';
import { type AdminSectionId, adminSectionIds, mayOpen } from '../admin/sections.ts';
import { useAccounts, useMe } from '../app/api.ts';
import { Frame } from '../screens/chat/decorations/Decoration.tsx';
import { avatarStyle } from '../avatarStyle.ts';
import { useChatMe } from '../screens/chat/me.ts';
import { t } from '../strings.ts';
import { sectionContent } from './content.tsx';
import s from './SettingsPage.module.css';
import { Icon, type PartId, type SectionId, sectionIcon, sectionIds, sectionName } from './sections.tsx';

/** Lower case, accents dropped: "securite" finds "Sécurité". */
function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** What the search leaves of the nav: the tabs that match, and under each the pages of it that do. */
export function filterNav(query: string): { id: SectionId; parts: PartId[] }[] {
  const q = fold(query.trim());
  return sectionIds.flatMap((id) => {
    const content = sectionContent[id];
    const pages = (Array.isArray(content) ? content : []).map((p) => p.id);
    if (!q) return [{ id, parts: [] }];
    if (fold(sectionName(id)).includes(q)) return [{ id, parts: [] }];
    const parts = pages.filter((p) => fold(t.parts[p]).includes(q));
    return parts.length ? [{ id, parts }] : [];
  });
}

/** The pages of the administration the search leaves: all of them when it names the group itself. */
export function filterAdmin(query: string): AdminSectionId[] {
  const q = fold(query.trim());
  if (!q || fold(t.admin.title).includes(q)) return [...adminSectionIds];
  return adminSectionIds.filter((id) => fold(t.admin.pages[id]).includes(q));
}

const adminIcons: Record<AdminSectionId, ReactNode> = {
  users: (
    <Icon d="M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.3 2.2 4 5" />
  ),
  signup: <Icon d="M15 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM8 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5M5 8v6M2 11h6" />,
  backup: <Icon d="M12 3v12M7 10l5 5 5-5M4 19h16" />,
  ai: (
    <Icon d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />
  ),
  chat: (
    <Icon d="M4 5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM19 9h1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1v3l-4-3h-4" />
  ),
  bots: (
    <Icon d="M8 8h8a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3zM12 8V5M10 4h4M9.5 13v1M14.5 13v1" />
  ),
  email: <Icon d="M3 6h18v12H3zM3 7l9 7 9-7" />,
  health: <Icon d="M3 12h4l3-7 4 14 3-7h4" />,
  audit: <Icon d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7" />,
};

/**
 * The left column of the settings window: the search, the tabs, the pages of the administration under their
 * own heading for those who may open them (the server refuses their routes to anyone else), and who
 * is signed in.
 */
export function SettingsNav({
  section,
  admin,
  query,
  onQuery,
}: {
  section: SectionId;
  admin?: AdminSectionId | undefined;
  query: string;
  onQuery: (query: string) => void;
}) {
  const me = useMe().data?.user;
  const accounts = useAccounts().data;
  const isAdmin = me?.isAdmin === true;
  const adminHeading = useId();
  const shown = useMemo(() => filterNav(query), [query]);
  const chatRole = useChatMe().data?.role;
  const adminShown = useMemo(
    () => filterAdmin(query).filter((page) => mayOpen(page, isAdmin, chatRole)),
    [query, isAdmin, chatRole],
  );
  const name = me ? (me.displayName ?? me.username) : '';
  return (
    <div className={s.navCol}>
      <label className={s.search}>
        <IconSearch width={15} height={15} aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t.settingsPage.search}
          aria-label={t.settingsPage.search}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <nav aria-label={t.settingsPage.nav} className={s.nav}>
        {shown.map(({ id, parts }) => (
          <div key={id} className={s.navGroup}>
            <NavItem
              href={`/settings/${id}`}
              icon={sectionIcon(id)}
              isActive={section === id && !admin && !query}
            >
              {sectionName(id)}
            </NavItem>
            {parts.map((p) => (
              <NavItem key={p} href={`/settings/${id}#${p}`} className={s.navPart}>
                {t.parts[p]}
              </NavItem>
            ))}
          </div>
        ))}
        {adminShown.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: a group of links inside the nav, not a form fieldset
          <div role="group" aria-labelledby={adminHeading} className={s.navGroup}>
            {/* Not a heading: the window's outline starts at the title of the page on the right. */}
            <p id={adminHeading} className={s.navHeading}>
              {t.admin.title}
            </p>
            {adminShown.map((id) => (
              <NavItem
                key={id}
                href={`/settings/admin/${id}`}
                icon={adminIcons[id]}
                isActive={admin === id && !query}
              >
                {t.admin.pages[id]}
              </NavItem>
            ))}
          </div>
        )}
        {shown.length === 0 && adminShown.length === 0 && (
          <p className={s.noMatch}>{t.settingsPage.noMatch}</p>
        )}
      </nav>
      <div className={s.who}>
        <Frame userId={me?.id} size={32}>
          <span aria-hidden="true" className={s.whoAvatar} style={avatarStyle(me?.avatarColor)}>
            {name.slice(0, 1).toUpperCase()}
          </span>
        </Frame>
        <span className={s.whoText}>
          <span className={s.whoName}>{name}</span>
          {accounts && <span className={s.whoSub}>{t.settingsPage.accountsCount(accounts.length)}</span>}
        </span>
      </div>
    </div>
  );
}
