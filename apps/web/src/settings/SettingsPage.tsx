import { t } from '../strings.ts';
import { AccountsList } from './AccountsList.tsx';
import { GeneralFields } from './GeneralFields.tsx';
import s from './SettingsPage.module.css';
import { type SectionId, sectionName } from './sections.tsx';

const subtitle: Partial<Record<SectionId, string>> = {
  general: t.settingsPage.generalHint,
  accounts: t.settingsPage.accountsHint,
};

/** One section of the settings as a full page. Only Général and Comptes have content so far. */
export function SettingsPage({ section }: { section: SectionId }) {
  return (
    <div className={s.scroll}>
      <div className={s.column}>
        <h1 className={s.title}>{sectionName(section)}</h1>
        <p className={s.sub}>{subtitle[section] ?? t.soon}</p>
        {section === 'general' && <GeneralFields variant="page" />}
        {section === 'accounts' && <AccountsList variant="page" />}
      </div>
    </div>
  );
}
