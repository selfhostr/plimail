import { IconSearch, NavItem } from '@plimail/ui';
import { Suspense, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { type AdminSectionId, adminSectionGroups, adminSectionIds, mayOpen } from '../admin/sections.ts';
import { useMe } from '../app/api.ts';
import { CallDock } from '../app/lazy.ts';
import { lazy } from '../app/lazyFile.tsx';
import { useActiveCall } from '../rooms/callStore.ts';
import { useChatMe } from '../screens/chat/me.ts';
import { t } from '../strings.ts';
import { sectionContent } from './content.tsx';
import { k } from './kit/strings.ts';
import s from './SettingsPage.module.css';
import {
  Icon,
  type PartId,
  type SectionId,
  sectionGroups,
  sectionIcon,
  sectionIds,
  sectionName,
} from './sections.tsx';

/** Every setting by name, with the words of every page: loaded when someone searches. */
const SearchResults = lazy(() => import('./search/SearchResults.tsx'));

/** Lower case, accents dropped: "securite" finds "Sécurité". */
function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** What the search leaves of the nav: the tabs that match, and under each the pages of it that do. */
export function filterNav(query: string): { id: SectionId; parts: PartId[] }[] {
  const q = fold(query.trim());
  return sectionIds.flatMap((id) => {
    const pages = sectionContent[id].parts ?? [];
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
  const names = (id: AdminSectionId) => t.admin.pages[id] + (id === 'services' ? ` ${k.servicesWords}` : '');
  return adminSectionIds.filter((id) => fold(names(id)).includes(q));
}

const adminPaths: Record<AdminSectionId, string> = {
  users:
    'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c1-3.5 3.5-5 7-5s6 1.5 7 5M16 5a3.5 3.5 0 0 1 0 7M18 15.5c2 .6 3.3 2 4 4.5',
  signup: 'M13 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM6 20c1-3.5 3.5-5 7-5s6 1.5 7 5M5 8v6M2 11h6',
  chat: 'M4 21V5h9v16M13 10h7v11M2 21h20M7 9h3M7 13h3M7 17h3',
  bots: 'M5 9h14v10H5zM12 5v4M9 14v.1M15 14v.1M12 5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  services: 'M15 14a5 5 0 1 0-4.6-3L4 17.5V20h3v-2h2v-2h2l1.2-1.2',
  email: 'M3 6h18v13H3zM3 7l9 6 9-6',
  health: 'M3 12h4l3-7 4 14 3-7h4',
  backup: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  audit: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7',
};

/**
 * The left column of the settings: the way out, the search, the tabs, the pages of the administration under their own heading for
 * those who may open them (the server refuses their routes to anyone else), and the call, if any.
 */
export function SettingsNav({
  section,
  admin,
  query,
  onQuery,
  onClose,
}: {
  section: SectionId;
  admin?: AdminSectionId | undefined;
  query: string;
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  const me = useMe().data?.user;
  const calling = useActiveCall() !== null;
  const isAdmin = me?.isAdmin === true;
  const adminHeading = useId();
  const nav = useRef<HTMLElement>(null);
  const shown = useMemo(() => filterNav(query), [query]);
  const chatRole = useChatMe().data?.role;
  const allowed = useCallback(
    (page: AdminSectionId) => mayOpen(page, isAdmin, chatRole),
    [isAdmin, chatRole],
  );
  const adminShown = useMemo(() => filterAdmin(query).filter(allowed), [query, allowed]);
  // The page in force stays in sight, in a low window as in the strip of a phone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page moves it, and so does the group of the administration when it comes
  useEffect(() => {
    nav.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [section, admin, adminShown.length]);
  return (
    <div className={s.navCol}>
      <button type="button" className={s.out} aria-label={t.settingsPage.close} onClick={onClose}>
        <Icon d="M15 5l-7 7 7 7" />
        {t.settingsPage.title}
      </button>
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
      <nav
        ref={nav}
        aria-label={t.settingsPage.nav}
        className={query.trim() ? `${s.nav} ${s.searching}` : s.nav}
      >
        {sectionGroups.map((ids) => {
          const here = shown.filter(({ id }) => (ids as readonly SectionId[]).includes(id));
          return (
            here.length > 0 && (
              <div key={ids[0]} className={s.navGroup}>
                {here.flatMap(({ id, parts }) => [
                  <NavItem
                    key={id}
                    href={`/settings/${id}`}
                    icon={sectionIcon(id)}
                    isActive={section === id && !admin && !query}
                  >
                    {sectionName(id)}
                  </NavItem>,
                  ...parts.map((p) => (
                    <NavItem key={p} href={`/settings/${id}#${p}`} className={s.navPart}>
                      {t.parts[p]}
                    </NavItem>
                  )),
                ])}
              </div>
            )
          );
        })}
        {adminShown.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: a group of links inside the nav, not a form fieldset
          <div role="group" aria-labelledby={adminHeading}>
            {/* Not a heading: the outline of the page starts at the title of the page on the right. */}
            <p id={adminHeading} className={s.navHeading}>
              {t.admin.title}
            </p>
            {adminSectionGroups.map((ids) => {
              const here = ids.filter((id) => adminShown.includes(id));
              return (
                here.length > 0 && (
                  <div key={ids[0]} className={s.navGroup}>
                    {here.map((id) => (
                      <NavItem
                        key={id}
                        href={`/settings/admin/${id}`}
                        icon={<Icon d={adminPaths[id]} />}
                        isActive={admin === id && !query}
                      >
                        {t.admin.pages[id]}
                      </NavItem>
                    ))}
                  </div>
                )
              );
            })}
          </div>
        )}
        {query.trim() && (
          <Suspense fallback={null}>
            <SearchResults
              query={query}
              mayOpen={allowed}
              others={shown.length > 0 || adminShown.length > 0}
              onOpen={() => {
                // On a phone the results cover the page they lead to.
                if (window.matchMedia?.('(max-width: 640px)').matches) onQuery('');
              }}
            />
          </Suspense>
        )}
      </nav>
      {calling && (
        <Suspense fallback={null}>
          <CallDock />
        </Suspense>
      )}
    </div>
  );
}
