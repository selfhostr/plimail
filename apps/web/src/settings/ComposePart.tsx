import { FONT_SIZES, FONT_STACKS, TEXT_COLORS } from '../screens/compose/defaults.ts';
import { t } from '../strings.ts';
import { Row, Select, Toggle } from './Controls.tsx';
import { Group, Manage } from './kit/Kit.tsx';
import { useGeneral, usePatchPreferences, usePreferencesQuery } from './prefs.ts';
import { sg } from './signatures/strings.ts';
import { TemplatesGroup } from './signatures/TemplatesGroup.tsx';

const undoValues = [10, 5, 30, 0] as const;

/** The options of a select with `''` for the default, plus the stored value when the list does not know it. */
function withStored(
  stored: string,
  base: readonly { value: string; label: string }[],
): { value: string; label: string }[] {
  return !stored || base.some((o) => o.value === stored)
    ? [...base]
    : [...base, { value: stored, label: stored }];
}

/** Courrier > Écriture: what every new message, reply and forward starts with. */
export function ComposePart() {
  const prefs = usePreferencesQuery().data;
  const patch = usePatchPreferences();
  const { undoDelay } = useGeneral().general;
  const family = prefs?.composeFontFamily ?? '';
  const size = prefs?.composeFontSize ?? '';
  const color = prefs?.composeFontColor ?? '';
  return (
    <Group title={t.parts.compose} at="compose">
      <Row label={t.general.composeFont}>
        {(aria) => (
          <Select<string>
            {...aria}
            value={family}
            onChange={(composeFontFamily) => patch.mutate({ composeFontFamily })}
            options={withStored(family, [
              { value: '', label: t.general.composeFontDefault },
              ...FONT_STACKS.map((f) => ({ value: f.stack, label: f.label })),
            ])}
          />
        )}
      </Row>
      <Row label={t.general.composeSize}>
        {(aria) => (
          <Select<string>
            {...aria}
            value={size}
            onChange={(composeFontSize) => patch.mutate({ composeFontSize })}
            options={withStored(size, [
              { value: '', label: t.general.composeSizeDefault },
              ...FONT_SIZES.map((v) => ({ value: v, label: v.replace('px', ' px') })),
            ])}
          />
        )}
      </Row>
      <Row label={t.general.composeColor}>
        {(aria) => (
          <Select<string>
            {...aria}
            value={color}
            onChange={(composeFontColor) => patch.mutate({ composeFontColor })}
            options={withStored(color, [
              { value: '', label: t.general.composeColorDefault },
              ...TEXT_COLORS.map((c) => ({ value: c.value, label: c.label })),
            ])}
          />
        )}
      </Row>
      <Row label={t.general.undo}>
        {(aria) => (
          <Select
            {...aria}
            value={undoDelay}
            onChange={(value) => patch.mutate({ undoSendDelay: value })}
            options={undoValues.map((value) => ({ value, label: t.general.undoDelays[value] }))}
          />
        )}
      </Row>
      <Row label={t.general.composePlain}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={prefs?.plaintextEmail === true}
            onChange={(plaintextEmail) => patch.mutate({ plaintextEmail })}
          />
        )}
      </Row>
      <Manage label={sg.templates}>
        <TemplatesGroup />
      </Manage>
    </Group>
  );
}
