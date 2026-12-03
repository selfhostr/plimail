import { useEffect } from 'react';
import { useMe } from '../app/api.ts';
import { t } from '../strings.ts';
import { type Part, sectionContent } from './content.tsx';
import { k } from './kit/strings.ts';
import s from './SettingsPage.module.css';
import { type PartId, type SectionId, sectionName } from './sections.tsx';

/**
 * One tab of the settings as a full page, across the whole width right of the left column. A tab with several
 * pages stacks them under their own titles; `part` is the one to bring into view (`/settings/about`, or the
 * `#rules` of an older address).
 */
export function SettingsPage({ section, part }: { section: SectionId; part?: PartId | null }) {
  const content = sectionContent[section];
  const isAdmin = useMe().data?.user.isAdmin === true;
  useEffect(() => {
    if (!part) return;
    document.getElementById(`settings-${part}`)?.scrollIntoView?.({ block: 'start' });
  }, [part]);
  const parts: Part[] | null = Array.isArray(content)
    ? content.filter((p) => p.id !== 'admin' || isAdmin)
    : null;
  const Single = Array.isArray(content) ? null : content;
  return (
    <div className={s.scroll}>
      {/* Keyed by the tab: another tab is another page, which fades in rather than swapping under the pointer. */}
      <div key={section} className={`${s.column} motion-fade-in`}>
        <h1 className={s.title}>{sectionName(section)}</h1>
        <p className={s.sub}>{k.hints[section]}</p>
        {Single && <Single />}
        {parts?.map(({ id, Content }) => (
          <section key={id} id={`settings-${id}`} aria-label={t.parts[id]} className={s.part}>
            {parts.length > 1 && (
              <>
                <h2 id={`settings-${id}-title`} className={s.partTitle}>
                  {t.parts[id]}
                </h2>
                <p className={s.partSub}>{k.partHints[id]}</p>
              </>
            )}
            <Content />
          </section>
        ))}
      </div>
    </div>
  );
}
