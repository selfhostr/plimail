import { Toggle } from '../settings/Controls.tsx';
import { ErrorText, Row } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { useNotifyPrefs } from './prefs.ts';
import { p } from './strings.ts';

/** A row of Réglages > Notifications: what a notification shows. Kept on this device, since the worker reads it there. */
export function HideContent() {
  const { prefs, update, error } = useNotifyPrefs();
  return (
    <>
      <Row label={p.hideContentRow} info={p.hideContentHint}>
        <Toggle
          aria-label={p.hideContentRow}
          checked={prefs.hideContent}
          onChange={(on) => void update({ hideContent: on })}
        />
      </Row>
      {error && <ErrorText>{k.saveError}</ErrorText>}
    </>
  );
}
