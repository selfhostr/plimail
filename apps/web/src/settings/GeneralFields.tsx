import type { ReactNode } from 'react';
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

const g = t.general;

const undoValues = [10, 5, 30, 0] as const;

/** The Général settings of docs/design/Reglages.dc.html, group by group. */
const groups: Record<GroupId, (h: ReturnType<typeof useGeneral>) => ReactNode> = {
  display: (h) => (
    <>
      <Row label={g.theme}>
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
      <Row label={g.textSize}>
        {() => (
          <Segmented<TextSize>
            legend={g.textSize}
            value={h.general.textSize}
            onChange={h.setTextSize}
            options={[
              { value: 'small', label: g.sizeSmall },
              { value: 'normal', label: g.sizeNormal },
              { value: 'large', label: g.sizeLarge },
            ]}
          />
        )}
      </Row>
      <Row label={g.density} hint={g.densityHint}>
        {() => (
          <Segmented<Density>
            legend={g.density}
            value={h.general.density}
            onChange={h.setDensity}
            options={[
              { value: 'compact', label: g.densityCompact },
              { value: 'normal', label: g.densityNormal },
              { value: 'airy', label: g.densityAiry },
            ]}
          />
        )}
      </Row>
      <Row label={g.threads}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.threads}
            onChange={(threadedView) => h.patch.mutate({ threadedView })}
          />
        )}
      </Row>
      <Row label={g.accountColors} info={g.accountColorsHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.accountColors}
            onChange={(showAccountColors) => h.patch.mutate({ showAccountColors })}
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
      <Row label={g.senderAddress} info={g.senderAddressHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.senderAddress}
            onChange={(showSenderAddress) => h.patch.mutate({ showSenderAddress })}
          />
        )}
      </Row>
      <Row label={g.images} info={g.imagesHint}>
        {(aria) => (
          <Select<ImagesMode>
            {...aria}
            value={h.general.images}
            onChange={(mode) => h.patch.mutate(imagesPatch(mode))}
            options={[
              { value: 'unknown', label: g.imagesUnknown },
              { value: 'block', label: g.imagesBlock },
              { value: 'always', label: g.imagesAlways },
              { value: 'never', label: g.imagesNever },
            ]}
          />
        )}
      </Row>
      <ImageWhitelist />
      <Row label={g.receipt}>
        {(aria) => (
          <Select<ReceiptMode>
            {...aria}
            value={h.general.receipts}
            onChange={(readReceiptReply) => h.patch.mutate({ readReceiptReply })}
            options={[
              { value: 'ask', label: g.receiptAsk },
              { value: 'always', label: g.receiptAlways },
              { value: 'never', label: g.receiptNever },
            ]}
          />
        )}
      </Row>
    </>
  ),
  sending: (h) => (
    <>
      <Row label={g.undo}>
        {(aria) => (
          <Select
            {...aria}
            value={h.general.undoDelay}
            onChange={(undoSendDelay) => h.patch.mutate({ undoSendDelay })}
            options={undoValues.map((value) => ({ value, label: g.undoDelays[value] }))}
          />
        )}
      </Row>
      <Row label={g.shortcuts}>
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
