import type { ReactNode } from 'react';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import { Row, Segmented, Select, Toggle } from './Controls.tsx';
import s from './Fields.module.css';
import { type ImagesMode, type Language, type MarkRead, type Theme, useGeneral } from './prefs.ts';

type Group = 'display' | 'reading' | 'sending';

const g = t.general;

const undoValues = [10, 5, 30, 0] as const;

/** The Général settings of docs/design/Reglages.dc.html, group by group. */
const groups: Record<Group, (h: ReturnType<typeof useGeneral>) => ReactNode> = {
  display: (h) => (
    <>
      <Row label={g.theme} hint={g.themeHint}>
        {() => (
          <Segmented<Theme>
            legend={g.theme}
            value={h.general.theme}
            onChange={h.setTheme}
            options={[
              { value: 'dark', label: g.themeDark },
              { value: 'light', label: g.themeLight },
              { value: 'system', label: g.themeSystem },
            ]}
          />
        )}
      </Row>
      <Row label={g.language}>
        {(aria) => (
          <Select<Language>
            {...aria}
            value={h.general.language}
            onChange={(language) => h.patch.mutate({ language })}
            options={[
              { value: 'fr', label: g.languages.fr },
              { value: 'en', label: g.languages.en },
              { value: 'de', label: g.languages.de },
            ]}
          />
        )}
      </Row>
      <Row label={g.threads} hint={g.threadsHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.threads}
            onChange={(threadedView) => h.patch.mutate({ threadedView })}
          />
        )}
      </Row>
    </>
  ),
  reading: (h) => (
    <>
      <Row label={g.markRead}>
        {(aria) => (
          <Select<MarkRead>
            {...aria}
            value={h.general.markRead}
            onChange={h.setMarkRead}
            options={[
              { value: 'immediate', label: g.markReadOptions.immediate },
              { value: 'delay', label: g.markReadOptions.delay(h.general.markReadDelay) },
              { value: 'manual', label: g.markReadOptions.manual },
            ]}
          />
        )}
      </Row>
      <Row label={g.images} hint={g.imagesHint}>
        {(aria) => (
          <Select<ImagesMode>
            {...aria}
            value={h.general.images}
            onChange={(remoteImages) => h.patch.mutate({ remoteImages })}
            options={[
              { value: 'ask', label: g.imagesAsk },
              { value: 'always', label: g.imagesAlways },
              { value: 'never', label: g.imagesNever },
            ]}
          />
        )}
      </Row>
    </>
  ),
  sending: (h) => (
    <>
      <Row label={g.undo} hint={g.undoHint}>
        {(aria) => (
          <Select
            {...aria}
            value={h.general.undoDelay}
            onChange={(undoSendDelay) => h.patch.mutate({ undoSendDelay })}
            options={undoValues.map((value) => ({ value, label: g.undoDelays[value] }))}
          />
        )}
      </Row>
      <Row label={g.reply}>
        {() => (
          <Segmented
            legend={g.reply}
            value={h.general.replyDefault}
            onChange={(replyDefault) => h.patch.mutate({ replyDefault })}
            options={[
              { value: 'reply', label: g.replyOne },
              { value: 'replyAll', label: g.replyAll },
            ]}
          />
        )}
      </Row>
      <Row label={g.shortcuts} hint={g.shortcutsHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.shortcuts}
            onChange={(shortcutsEnabled) => h.patch.mutate({ shortcutsEnabled })}
          />
        )}
      </Row>
    </>
  ),
};

/** The Général settings: the three groups side by side, as many on a line as the width allows. */
export function GeneralFields() {
  const h = useGeneral();
  return (
    <div className={s.page}>
      <div className={s.grid}>
        {(['display', 'reading', 'sending'] as const).map((k) => (
          <section key={k} className={s.section}>
            <h2 className={s.group}>{t.groups[k]}</h2>
            {groups[k](h)}
          </section>
        ))}
      </div>
      {h.query.isError && (
        <LoadError message={t.settingsPage.prefsError} onRetry={() => void h.query.refetch()} />
      )}
      {h.patch.isError && (
        <p role="alert" className={s.error}>
          {t.settingsPage.saveError}
        </p>
      )}
    </div>
  );
}
