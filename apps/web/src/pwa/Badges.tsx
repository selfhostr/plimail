import { Toggle } from '../settings/Controls.tsx';
import { ErrorText, Group, Row } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { usePatchPreferences, usePreferencesQuery } from '../settings/prefs.ts';
import { p } from './strings.ts';

/**
 * Réglages › Notifications: the unread count on the app icon (installed app, `showAppBadge`) and in the title of the
 * browser's tab (`showFaviconBadge`). Both are on until the user turns them off.
 */
export function Badges() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  return (
    <Group title={p.badgeTitle}>
      <Row label={p.badgeRow} info={p.badgeHint}>
        <Toggle
          aria-label={p.badgeRow}
          checked={query.data?.showAppBadge !== false}
          // A save before the preferences are known would overwrite the user's choice with the default.
          disabled={query.data === undefined}
          onChange={(showAppBadge) => patch.mutate({ showAppBadge })}
        />
      </Row>
      <Row label={p.tabBadgeRow}>
        <Toggle
          aria-label={p.tabBadgeRow}
          checked={query.data?.showFaviconBadge !== false}
          disabled={query.data === undefined}
          onChange={(showFaviconBadge) => patch.mutate({ showFaviconBadge })}
        />
      </Row>
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}
