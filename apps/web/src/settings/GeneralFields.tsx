import type { ReactNode } from 'react';
import type { TimeFormat } from '../i18n/core.ts';
import { LANGUAGES, type Language } from '../i18n/languages.ts';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import type { Density, TextSize } from './appearance.ts';
import { Row, Segmented, Select, Toggle } from './Controls.tsx';
import { ImageWhitelist } from './ImageWhitelist.tsx';
import { ErrorText, Grid, Group } from './kit/Kit.tsx';
import {
  type ImagesMode,
  imagesPatch,
  type MarkRead,
  type ReceiptMode,
  type Theme,
  useGeneral,
} from './prefs.ts';

type GroupId = 'display' | 'reading' | 'sending';

const undoValues = [10, 5, 30, 0] as const;

/** The Général settings of apps/web/e2e/mockups/Reglages.dc.html, group by group. */
const groups: Record<GroupId, (h: ReturnType<typeof useGeneral>) => ReactNode> = {
  display: (h) => (
    <>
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
      <Row label={t.general.timeFormat} hint={t.general.timeFormatHint}>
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
      <Row label={t.general.density} hint={t.general.densityHint}>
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
      <Row label={t.general.together} info={t.general.togetherHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.together}
            // A save before the preferences are known would overwrite the user's choice with the default.
            disabled={h.query.data === undefined}
            onChange={(keepConversationsTogether) => h.patch.mutate({ keepConversationsTogether })}
          />
        )}
      </Row>
      <Row label={t.general.accountColors} info={t.general.accountColorsHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.accountColors}
            onChange={(showAccountColors) => h.patch.mutate({ showAccountColors })}
          />
        )}
      </Row>
      <Row label={t.general.sidebarColors} info={t.general.sidebarColorsHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.sidebarColors}
            onChange={(sidebarAccountColors) => h.patch.mutate({ sidebarAccountColors })}
          />
        )}
      </Row>
      <Row label={t.general.allInboxes} info={t.general.allInboxesHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.allInboxes}
            onChange={(showAllInboxes) => h.patch.mutate({ showAllInboxes })}
          />
        )}
      </Row>
    </>
  ),
  reading: (h) => (
    <>
      <Row label={t.general.markRead}>
        {(aria) => (
          <Select<MarkRead>
            {...aria}
            value={h.general.markRead}
            onChange={h.setMarkRead}
            options={[
              { value: 'immediate', label: t.general.markReadOptions.immediate },
              { value: 'delay', label: t.general.markReadOptions.delay(h.general.markReadDelay) },
              { value: 'manual', label: t.general.markReadOptions.manual },
            ]}
          />
        )}
      </Row>
      <Row label={t.general.senderAddress} info={t.general.senderAddressHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.senderAddress}
            onChange={(showSenderAddress) => h.patch.mutate({ showSenderAddress })}
          />
        )}
      </Row>
      <Row label={t.general.images} info={t.general.imagesHint}>
        {(aria) => (
          <Select<ImagesMode>
            {...aria}
            value={h.general.images}
            onChange={(mode) => h.patch.mutate(imagesPatch(mode))}
            options={[
              { value: 'unknown', label: t.general.imagesUnknown },
              { value: 'block', label: t.general.imagesBlock },
              { value: 'always', label: t.general.imagesAlways },
              { value: 'never', label: t.general.imagesNever },
            ]}
          />
        )}
      </Row>
      <ImageWhitelist />
      <Row label={t.general.receipt}>
        {(aria) => (
          <Select<ReceiptMode>
            {...aria}
            value={h.general.receipts}
            onChange={(readReceiptReply) => h.patch.mutate({ readReceiptReply })}
            options={[
              { value: 'ask', label: t.general.receiptAsk },
              { value: 'always', label: t.general.receiptAlways },
              { value: 'never', label: t.general.receiptNever },
            ]}
          />
        )}
      </Row>
    </>
  ),
  sending: (h) => (
    <>
      <Row label={t.general.undo}>
        {(aria) => (
          <Select
            {...aria}
            value={h.general.undoDelay}
            onChange={(undoSendDelay) => h.patch.mutate({ undoSendDelay })}
            options={undoValues.map((value) => ({ value, label: t.general.undoDelays[value] }))}
          />
        )}
      </Row>
      <Row label={t.general.shortcuts}>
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

/** The Général settings: the three groups, one under the other. */
export function GeneralFields() {
  const h = useGeneral();
  return (
    <>
      <Grid>
        {(['display', 'reading', 'sending'] as const).map((k) => (
          <Group key={k} title={t.groups[k]}>
            {groups[k](h)}
          </Group>
        ))}
      </Grid>
      {h.query.isError && (
        <LoadError message={t.settingsPage.prefsError} onRetry={() => void h.query.refetch()} />
      )}
      {h.patch.isError && <ErrorText>{t.settingsPage.saveError}</ErrorText>}
    </>
  );
}
