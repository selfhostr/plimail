import { IconSearch, NavItem } from '@plimail/ui';
import { useMemo } from 'react';
import { useAccounts, useMe } from '../app/api.ts';
import { t } from '../strings.ts';
import { sectionContent } from './content.tsx';
import s from './SettingsPage.module.css';
import { type PartId, type SectionId, sectionIcon, sectionIds, sectionName } from './sections.tsx';

/** Lower case, accents dropped: "securite" finds "Sécurité". */
function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** What the search leaves of the nav: the tabs that match, and under each the pages of it that do. */
export function filterNav(query: string, isAdmin: boolean): { id: SectionId; parts: PartId[] }[] {
  const q = fold(query.trim());
  return sectionIds.flatMap((id) => {
    const content = sectionContent[id];
    const pages = (Array.isArray(content) ? content : [])
      .map((p) => p.id)
      .filter((p) => p !== 'admin' || isAdmin);
    if (!q) return [{ id, parts: [] }];
    if (fold(sectionName(id)).includes(q)) return [{ id, parts: [] }];
    const parts = pages.filter((p) => fold(t.parts[p]).includes(q));
    return parts.length ? [{ id, parts }] : [];
  });
}

/** The left column of the settings window: the search, the seven tabs, and who is signed in. */
export function SettingsNav({
  section,
  query,
  onQuery,
}: {
  section: SectionId;
  query: string;
  onQuery: (query: string) => void;
}) {
  const me = useMe().data?.user;
  const accounts = useAccounts().data;
  const isAdmin = me?.isAdmin === true;
  const shown = useMemo(() => filterNav(query, isAdmin), [query, isAdmin]);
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
            <NavItem href={`/settings/${id}`} icon={sectionIcon(id)} isActive={section === id && !query}>
              {sectionName(id)}
            </NavItem>
            {parts.map((p) => (
              <NavItem key={p} href={`/settings/${id}#${p}`} className={s.navPart}>
                {t.parts[p]}
              </NavItem>
            ))}
          </div>
        ))}
        {shown.length === 0 && <p className={s.noMatch}>{t.settingsPage.noMatch}</p>}
      </nav>
      <div className={s.who}>
        <span aria-hidden="true" className={s.whoAvatar}>
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className={s.whoText}>
          <span className={s.whoName}>{name}</span>
          {accounts && <span className={s.whoSub}>{t.settingsPage.accountsCount(accounts.length)}</span>}
        </span>
      </div>
    </div>
  );
}
