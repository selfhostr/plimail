import { usePatchPreferences, usePreferencesQuery } from '../settings/prefs.ts';
import { Toggle } from '../settings/Controls.tsx';
import { ErrorText, Group, Row } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { p } from './strings.ts';

/** Réglages › Notifications: the unread count on the app icon (installed app), `showAppBadge`. */
export function AppBadge() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  return (
    <Group title={p.badgeTitle}>
      <Row label={p.badgeRow} hint={p.badgeHint}>
        <Toggle
          aria-label={p.badgeRow}
          checked={query.data?.showAppBadge !== false}
          // A save before the preferences are known would overwrite the user's choice with the default.
          disabled={query.data === undefined}
          onChange={(showAppBadge) => patch.mutate({ showAppBadge })}
        />
      </Row>
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}
