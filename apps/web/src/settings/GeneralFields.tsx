import type { TimeFormat } from '../i18n/core.ts';
import { LANGUAGES, type Language } from '../i18n/languages.ts';
import { useChatEnabled } from '../screens/chat/me.ts';
import { tb } from '../screens/chat/moreStrings.ts';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import type { Density, TextSize } from './appearance.ts';
import { Row, Segmented, Select, Toggle } from './Controls.tsx';
import { ErrorText, Group, Groups } from './kit/Kit.tsx';
import { Preview } from './Preview.tsx';
import { ProfileGroup } from './ProfileGroup.tsx';
import { type Theme, useGeneral } from './prefs.ts';
import { ShortcutsButton } from './ShortcutsPart.tsx';

/** Réglages > Général: what holds for the whole app, and what the Messagerie shows of its user. */
export function GeneralFields() {
  const h = useGeneral();
  const chat = useChatEnabled();
  return (
    <Groups>
      <Group title={t.groups.display}>
        <Row label={t.general.theme}>
          {() => (
            <Segmented<Theme>
              legend={t.general.theme}
              value={h.general.theme}
              onChange={h.setTheme}
              options={[
                { value: 'dark', label: t.general.themeDark },
                { value: 'light', label: t.general.themeLight },
                { value: 'system', label: t.general.themeSystem },
              ]}
            />
          )}
        </Row>
        <Row label={t.general.textSize}>
          {() => (
            <Segmented<TextSize>
              legend={t.general.textSize}
              value={h.general.textSize}
              onChange={h.setTextSize}
              options={[
                { value: 'small', label: t.general.sizeSmall },
                { value: 'normal', label: t.general.sizeNormal },
                { value: 'large', label: t.general.sizeLarge },
              ]}
            />
          )}
        </Row>
        <Row label={t.general.density}>
          {() => (
            <Segmented<Density>
              legend={t.general.density}
              value={h.general.density}
              onChange={h.setDensity}
              options={[
                { value: 'compact', label: t.general.densityCompact },
                { value: 'normal', label: t.general.densityNormal },
                { value: 'airy', label: t.general.densityAiry },
              ]}
            />
          )}
        </Row>
      </Group>
      <Preview />
      <Group title={t.groups.keyboard}>
        <Row label={t.general.language}>
          {(aria) => (
            <Select<Language>
              {...aria}
              aria-label={t.general.language}
              value={h.general.language}
              onChange={h.setLanguage}
              options={LANGUAGES.map((l) => ({
                value: l.code,
                label: l.status === 'review' ? `${l.name} (${t.general.toReview})` : l.name,
              }))}
            />
          )}
        </Row>
        <Row label={t.general.timeFormat}>
          {() => (
            <Segmented<TimeFormat>
              legend={t.general.timeFormat}
              value={h.general.timeFormat}
              onChange={h.setTimeFormat}
              options={[
                { value: 'auto', label: t.general.timeAuto },
                { value: '24', label: t.general.time24 },
                { value: '12', label: t.general.time12 },
              ]}
            />
          )}
        </Row>
        <Row label={t.general.shortcuts}>
          {(aria) => (
            <>
              <ShortcutsButton />
              <Toggle
                {...aria}
                checked={h.general.shortcuts}
                onChange={(shortcutsEnabled) => h.patch.mutate({ shortcutsEnabled })}
              />
            </>
          )}
        </Row>
      </Group>
      {chat && <ProfileGroup />}
      {chat && (
        <Group title={tb.column.title}>
          <Row label={tb.column.first}>
            {() => (
              <Segmented<'people' | 'channels'>
                legend={tb.column.first}
                value={h.query.data?.chatFirst ?? 'people'}
                onChange={(chatFirst) => h.patch.mutate({ chatFirst })}
                options={[
                  { value: 'people', label: tb.column.people },
                  { value: 'channels', label: tb.column.channels },
                ]}
              />
            )}
          </Row>
        </Group>
      )}
      {h.query.isError && (
        <LoadError message={t.settingsPage.prefsError} onRetry={() => void h.query.refetch()} />
      )}
      {h.patch.isError && <ErrorText>{t.settingsPage.saveError}</ErrorText>}
    </Groups>
  );
}
