import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import { ComposePart } from './ComposePart.tsx';
import { Row, Select, Toggle } from './Controls.tsx';
import { ImageWhitelist } from './ImageWhitelist.tsx';
import { ErrorText, Grid, Group } from './kit/Kit.tsx';
import {
  type AfterRemove,
  type ImagesMode,
  imagesPatch,
  type MarkRead,
  type ReceiptMode,
  useGeneral,
} from './prefs.ts';

/** Courrier, its first groups: how the mail shows and answers an action, then what a new message starts with. */
export function BehaviourPart() {
  const h = useGeneral();
  return (
    <Grid>
      <Group title={t.groups.reading}>
        <Row label={t.general.together}>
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
        <Row label={t.general.allInboxes}>
          {(aria) => (
            <Toggle
              {...aria}
              checked={h.general.allInboxes}
              onChange={(showAllInboxes) => h.patch.mutate({ showAllInboxes })}
            />
          )}
        </Row>
        <Row label={t.general.accountColors}>
          {(aria) => (
            <Toggle
              {...aria}
              checked={h.general.accountColors}
              onChange={(showAccountColors) => h.patch.mutate({ showAccountColors })}
            />
          )}
        </Row>
        <Row label={t.general.sidebarColors}>
          {(aria) => (
            <Toggle
              {...aria}
              checked={h.general.sidebarColors}
              onChange={(sidebarAccountColors) => h.patch.mutate({ sidebarAccountColors })}
            />
          )}
        </Row>
        <Row label={t.general.senderAddress}>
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
        <Row label={t.general.undoNotices}>
          {(aria) => (
            <Toggle
              {...aria}
              checked={h.general.undoNotices}
              onChange={(undoNotices) => h.patch.mutate({ undoNotices })}
            />
          )}
        </Row>
        <Row label={t.general.afterRemove}>
          {(aria) => (
            <Select<AfterRemove>
              {...aria}
              value={h.general.afterRemove}
              onChange={(afterRemove) => h.patch.mutate({ afterRemove })}
              options={[
                { value: 'list', label: t.general.afterRemoveList },
                { value: 'next', label: t.general.afterRemoveNext },
                { value: 'previous', label: t.general.afterRemovePrevious },
              ]}
            />
          )}
        </Row>
      </Group>
      <ComposePart />
      {h.query.isError && (
        <LoadError message={t.settingsPage.prefsError} onRetry={() => void h.query.refetch()} />
      )}
      {h.patch.isError && <ErrorText>{t.settingsPage.saveError}</ErrorText>}
    </Grid>
  );
}
