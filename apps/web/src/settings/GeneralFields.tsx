import { Fragment, type ReactNode } from 'react';
import { t } from '../strings.ts';
import { Row, Segmented, Select, Toggle } from './Controls.tsx';
import s from './Fields.module.css';
import { type ImagesMode, type Language, setLocalPref, type Theme, useGeneral } from './prefs.ts';

export type Variant = 'page' | 'panel';

type Setting = {
  id: string;
  group: 'display' | 'reading' | 'sending';
  /** Shown in the panel without a search; the others appear when a search finds them. */
  inPanel: boolean;
  /** What the search looks at, per layout: the label and the hint. */
  text: (v: Variant) => string;
  render: (v: Variant, g: ReturnType<typeof useGeneral>) => ReactNode;
};

const g = t.general;

const undoValues = [10, 5, 30, 0] as const;

export const generalSettings: Setting[] = [
  {
    id: 'theme',
    group: 'display',
    inPanel: true,
    text: () => `${g.theme} ${g.themeDark} ${g.themeLight} ${g.themeSystem}`,
    render: (v, h) => (
      <Row label={g.theme} hint={v === 'page' ? g.themeHint : undefined}>
        {() => (
          <Segmented<Theme>
            legend={g.theme}
            value={h.general.theme}
            onChange={(theme) => h.patch.mutate({ theme })}
            options={[
              { value: 'dark', label: g.themeDark },
              { value: 'light', label: g.themeLight },
              { value: 'system', label: g.themeSystem },
            ]}
          />
        )}
      </Row>
    ),
  },
  {
    id: 'language',
    group: 'display',
    inPanel: false,
    text: () => `${g.language} ${Object.values(g.languages).join(' ')}`,
    render: (_v, h) => (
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
    ),
  },
  {
    id: 'threads',
    group: 'display',
    inPanel: true,
    text: () => `${g.threads} ${g.threadsHint}`,
    render: (v, h) => (
      <Row label={v === 'page' ? g.threads : g.threadsPanel} hint={v === 'page' ? g.threadsHint : undefined}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.threads}
            onChange={(threadedView) => h.patch.mutate({ threadedView })}
          />
        )}
      </Row>
    ),
  },
  {
    id: 'markRead',
    group: 'reading',
    inPanel: false,
    text: () => `${g.markRead} ${Object.values(g.markReadOptions).join(' ')}`,
    render: (_v, h) => (
      <Row label={g.markRead}>
        {(aria) => (
          <Select
            {...aria}
            value={h.local.markRead}
            onChange={(value) => setLocalPref('markRead', value)}
            options={[
              { value: 'open', label: g.markReadOptions.open },
              { value: 'delay', label: g.markReadOptions.delay },
              { value: 'manual', label: g.markReadOptions.manual },
            ]}
          />
        )}
      </Row>
    ),
  },
  {
    id: 'images',
    group: 'reading',
    inPanel: true,
    text: (v) => `${g.images} ${v === 'page' ? g.imagesHint : g.imagesPanelHint}`,
    render: (v, h) => (
      <Row label={g.images} hint={v === 'page' ? g.imagesHint : g.imagesPanelHint}>
        {(aria) => (
          <Select<ImagesMode>
            {...aria}
            value={h.general.images}
            onChange={h.setImages}
            options={[
              { value: 'ask', label: g.imagesAsk },
              { value: 'always', label: v === 'page' ? g.imagesPageAlways : g.imagesAlways },
              { value: 'never', label: v === 'page' ? g.imagesPageNever : g.imagesNever },
            ]}
          />
        )}
      </Row>
    ),
  },
  {
    id: 'undo',
    group: 'sending',
    inPanel: true,
    text: () => `${g.undo} ${g.undoHint}`,
    render: (v, h) => (
      <Row label={g.undo} hint={v === 'page' ? g.undoHint : undefined}>
        {(aria) => (
          <Select
            {...aria}
            value={h.local.undoDelay}
            onChange={(value) => setLocalPref('undoDelay', value)}
            options={undoValues.map((value) => ({
              value,
              label: (v === 'page' ? g.undoPage : g.undoPanel)[value],
            }))}
          />
        )}
      </Row>
    ),
  },
  {
    id: 'reply',
    group: 'sending',
    inPanel: false,
    text: () => `${g.reply} ${g.replyOne} ${g.replyAll}`,
    render: (_v, h) => (
      <Row label={g.reply}>
        {() => (
          <Segmented
            legend={g.reply}
            value={h.local.replyDefault}
            onChange={(value) => setLocalPref('replyDefault', value)}
            options={[
              { value: 'reply', label: g.replyOne },
              { value: 'replyAll', label: g.replyAll },
            ]}
          />
        )}
      </Row>
    ),
  },
  {
    id: 'shortcuts',
    group: 'sending',
    inPanel: false,
    text: () => `${g.shortcuts} ${g.shortcutsHint}`,
    render: (_v, h) => (
      <Row label={g.shortcuts} hint={g.shortcutsHint}>
        {(aria) => (
          <Toggle {...aria} checked={h.local.shortcuts} onChange={(on) => setLocalPref('shortcuts', on)} />
        )}
      </Row>
    ),
  },
];

/** Lowercase without accents, so « ete » finds « été ». */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function matchingSettings(variant: Variant, query: string): Setting[] {
  const q = fold(query.trim());
  if (!q) return variant === 'page' ? generalSettings : generalSettings.filter((x) => x.inPanel);
  return generalSettings.filter((x) => fold(x.text(variant)).includes(q));
}

/** The Général settings. On the page they come in three groups; in the panel as one list. */
export function GeneralFields({ variant, query = '' }: { variant: Variant; query?: string }) {
  const h = useGeneral();
  const list = matchingSettings(variant, query);
  const groups = (['display', 'reading', 'sending'] as const).filter((k) => list.some((x) => x.group === k));
  return (
    <div className={variant === 'page' ? s.page : s.panel}>
      {variant === 'page'
        ? groups.map((k) => (
            <Fragment key={k}>
              <h2 className={s.group}>{t.groups[k]}</h2>
              {list
                .filter((x) => x.group === k)
                .map((x) => (
                  <Fragment key={x.id}>{x.render(variant, h)}</Fragment>
                ))}
            </Fragment>
          ))
        : list.map((x) => <Fragment key={x.id}>{x.render(variant, h)}</Fragment>)}
      {h.query.isError && (
        <p role="alert" className={s.error}>
          {t.settingsPage.prefsError}
        </p>
      )}
      {h.patch.isError && (
        <p role="alert" className={s.error}>
          {t.settingsPage.saveError}
        </p>
      )}
    </div>
  );
}
