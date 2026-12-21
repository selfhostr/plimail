import { t } from '../strings.ts';
import { ComposePart } from './ComposePart.tsx';
import { Row, Select, Toggle } from './Controls.tsx';
import { ImageWhitelist } from './ImageWhitelist.tsx';
import { Grid, Group } from './kit/Kit.tsx';
import { type AfterRemove, useGeneral } from './prefs.ts';
import { ShortcutsPart } from './ShortcutsPart.tsx';

/** Courrier > Lecture et rédaction: how the mail screen answers an action, what a new message starts with, the keys. */
export function BehaviourPart() {
  const h = useGeneral();
  return (
    <Grid>
      <Group title={t.groups.reading}>
        <Row label={t.general.undoNotices} info={t.general.undoNoticesHint}>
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
        <ImageWhitelist />
      </Group>
      <ComposePart />
      <ShortcutsPart />
    </Grid>
  );
}
