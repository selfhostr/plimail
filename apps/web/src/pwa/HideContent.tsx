import { Toggle } from '../settings/Controls.tsx';
import { ErrorText, Group, Row } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { useNotifyPrefs } from './prefs.ts';
import { p } from './strings.ts';

/** Réglages > Notifications: what a notification shows. Kept on this device, since the worker reads it there. */
export function HideContent() {
  const { prefs, update, error } = useNotifyPrefs();
  return (
    <Group title={p.contentTitle}>
      <Row label={p.hideContentRow} info={p.hideContentHint}>
        <Toggle
          aria-label={p.hideContentRow}
          checked={prefs.hideContent}
          onChange={(on) => void update({ hideContent: on })}
        />
      </Row>
      {error && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}
