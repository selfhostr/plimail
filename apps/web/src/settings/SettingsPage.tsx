import { IconClose } from '@plimail/ui';
import { Link, useRouter } from '@tanstack/react-router';
import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { type AdminSectionId, mayOpen } from '../admin/sections.ts';
import { useMe } from '../app/api.ts';
import { AdminPage, SettingsDock } from '../app/lazy.ts';
import { useActiveCall } from '../rooms/callStore.ts';
import { useChatMe } from '../screens/chat/me.ts';
import { t } from '../strings.ts';
import { backgroundView } from './background.ts';
import { type Part, sectionContent } from './content.tsx';
import { Loading } from './kit/Kit.tsx';
import { SettingsNav } from './SettingsNav.tsx';
import s from './SettingsPage.module.css';
import { type PartId, type SectionId, sectionName } from './sections.tsx';
import { EventsGroup } from './security/EventsGroup.tsx';
import { sec } from './security/strings.ts';

/**
 * The settings as a window over the app (900 x 640, centred, the view they were opened from dimmed behind). The
 * address still names the tab and the page (`/settings/about`, or the `#rules` of an older address); closing
 * (the cross, Échap, a click on the dim) goes back to the view the user came from, or to the mail.
 * A tab with several pages stacks them under their own titles; `part` is the one to bring into view.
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
  const content = sectionContent[section];
  const me = useMe().data?.user;
  const chatRole = useChatMe().data?.role;
  const calling = useActiveCall() !== null;
  const router = useRouter();
  const titleId = useId();
  const [query, setQuery] = useState('');
  const dialogRef = useRef<HTMLElement>(null);
  // The window is modal: React Aria hides the rest from assistive tech, this says so on the dialog itself.
  useEffect(() => dialogRef.current?.setAttribute('aria-modal', 'true'));
  useEffect(() => {
    if (!part) return;
    document.getElementById(`settings-${part}`)?.scrollIntoView?.({ block: 'start' });
  }, [part]);
  const parts: Part[] | null = admin || sub ? null : Array.isArray(content) ? content : null;
  const Single = admin || sub || Array.isArray(content) ? null : content;
  // Who may not open an admin page never sees its name, only « Accès réservé » under this title.
  const title = admin
    ? me && !mayOpen(admin, me.isAdmin, chatRole)
      ? t.admin.title
      : t.admin.pages[admin]
    : sub
      ? sec.events.title
      : sectionName(section);
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) router.history.push(backgroundView());
      }}
      className={s.overlay}
    >
      <Modal className={calling ? `${s.modal} ${s.modalCall}` : s.modal}>
        <Dialog aria-labelledby={titleId} data-settings-window="" ref={dialogRef} className={s.dialog}>
          {({ close }) => (
            <>
              {calling && (
                <Suspense fallback={null}>
                  <SettingsDock />
                </Suspense>
              )}
              <SettingsNav section={section} admin={admin} query={query} onQuery={setQuery} />
              <div className={s.content}>
                <header className={s.head}>
                  <h1 id={titleId} className={s.title}>
                    {title}
                  </h1>
                  <button
                    type="button"
                    className={s.closeBtn}
                    aria-label={t.settingsPage.close}
                    onClick={close}
                  >
                    <IconClose width={18} height={18} aria-hidden="true" />
                  </button>
                </header>
                <div className={s.scroll} data-settings-content="">
                  {/* Keyed by the tab: another tab is another page, which fades in rather than swapping under the pointer. */}
                  <div
                    key={admin ? `admin/${admin}` : sub ? `${section}/${sub}` : section}
                    className={`${s.column} motion-fade-in`}
                  >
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
                    {Single && <Single />}
                    {parts?.map(({ id, Content }) => (
                      <section key={id} id={`settings-${id}`} aria-label={t.parts[id]} className={s.part}>
                        {parts.length > 1 && (
                          <h2 id={`settings-${id}-title`} className={s.partTitle}>
                            {t.parts[id]}
                          </h2>
                        )}
                        <Content />
                      </section>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
