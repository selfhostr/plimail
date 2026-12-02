import s from './SettingsPage.module.css';
import { sectionContent } from './content.tsx';
import { k } from './kit/strings.ts';
import { type SectionId, sectionName } from './sections.tsx';

/** One section of the settings as a full page, across the whole width right of the left column. */
export function SettingsPage({ section }: { section: SectionId }) {
  const Content = sectionContent[section];
  return (
    <div className={s.scroll}>
      <div className={s.column}>
        <h1 className={s.title}>{sectionName(section)}</h1>
        <p className={s.sub}>{k.hints[section]}</p>
        {Content && <Content />}
      </div>
    </div>
  );
}
