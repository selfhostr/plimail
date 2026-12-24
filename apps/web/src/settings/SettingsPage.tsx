import { Link, useRouter } from '@tanstack/react-router';
import { Suspense, useEffect, useEffectEvent, useRef, useState } from 'react';
import { type AdminSectionId, mayOpen } from '../admin/sections.ts';
import { useMe } from '../app/api.ts';
import { AdminPage } from '../app/lazy.ts';
import { useChatMe } from '../screens/chat/me.ts';
import { t } from '../strings.ts';
import { backgroundView } from './background.ts';
import { sectionContent } from './content.tsx';
import { useWayBack } from './focus.ts';
import { Loading } from './kit/Kit.tsx';
import { SettingsNav } from './SettingsNav.tsx';
import s from './SettingsPage.module.css';
import { type PartId, partAnchor, type SectionId, sectionName } from './sections.tsx';
import { EventsGroup } from './security/EventsGroup.tsx';
import { sec } from './security/strings.ts';

/** What Escape means something else in: it leaves a field (shortcuts/GlobalKeys.tsx), closes a menu or a dialog. */
const KEEPS_ESCAPE =
  'select, textarea, [contenteditable], input:not([type="checkbox"], [type="radio"], [type="range"]), [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * The settings, a page of the app: their own column in place of the app's, the page of the tab beside it over the
 * whole width. The address names the tab and the page (`/settings/about`, or the `#rules` of an older address); the
 * arrow above the column and Échap go back to the view the user came from, or to the mail, and so does the browser's
 * own way back.
 * `part` is the page of a tab to bring into view.
 * `admin` names a page of the administration (`/settings/admin/users`), which an admin finds in the same
 * navigation; it shows instead of the tab.
 */
export function SettingsPage({
  section,
  part,
  admin,
  sub,
}: {
  section: SectionId;
  part?: PartId | null;
  admin?: AdminSectionId;
  /** A page below a tab, with its own title and a way back (`/settings/security/journal`). */
  sub?: 'journal';
}) {
  const me = useMe().data?.user;
  const chatRole = useChatMe().data?.role;
  const router = useRouter();
  const [query, setQuery] = useState('');
  const pageRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const shown = admin ? `admin/${admin}` : sub ? `${section}/${sub}` : section;
  useWayBack(titleRef, shown);
  useEffect(() => {
    if (!part) return;
    document.getElementById(`settings-${partAnchor(part)}`)?.scrollIntoView?.({ block: 'start' });
  }, [part]);
  const close = () => router.history.push(backgroundView());
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    const at = e.target instanceof Element ? e.target : null;
    if (at && at !== document.body && !pageRef.current?.contains(at)) return;
    if (at?.closest(KEEPS_ESCAPE)) return;
    close();
  });
  // On the window: whatever takes its own Escape (a tip, a menu, a key being chosen) has done so by then.
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const Tab = admin || sub ? null : sectionContent[section].Content;
  // Who may not open an admin page never sees its name, only « Accès réservé » under this title.
  const title = admin
    ? me && !mayOpen(admin, me.isAdmin, chatRole)
      ? t.admin.title
      : t.admin.pages[admin]
    : sub
      ? sec.events.title
      : sectionName(section);
  return (
    <div ref={pageRef} data-settings-page="" className={s.settings}>
      <SettingsNav section={section} admin={admin} query={query} onQuery={setQuery} onClose={close} />
      <div className={s.scroll} data-settings-content="">
        <h1 ref={titleRef} tabIndex={-1} className={s.title}>
          {title}
        </h1>
        {/* Keyed by the tab: another tab is another page, which fades in rather than swapping under the pointer. */}
        <div key={shown} className="motion-fade-in">
          {admin && (
            <Suspense fallback={<Loading />}>
              <AdminPage section={admin} />
            </Suspense>
          )}
          {sub && (
            <>
              <Link
                to="/settings/$section"
                params={{ section }}
                className={s.back}
                aria-label={sec.events.backLabel}
              >
                <span aria-hidden="true">‹</span> {sec.events.back}
              </Link>
              <EventsGroup />
            </>
          )}
          {Tab && <Tab />}
        </div>
      </div>
    </div>
  );
}
