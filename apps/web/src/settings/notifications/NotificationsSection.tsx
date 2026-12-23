import { useMe } from '../../app/api.ts';
import { Badges } from '../../pwa/Badges.tsx';
import { HideContent } from '../../pwa/HideContent.tsx';
import { Grid, Group, PrimaryButton, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { pt } from './copy.ts';
import { CopyBraveAddress, PushProblem } from './PushProblem.tsx';
import { usePushState } from './pushStore.ts';
import { MutedThreads, QuietHoursGroup, Vips } from './Rules.tsx';
import { SoundGroup } from './Sound.tsx';
import { SourcesTable } from './SourcesTable.tsx';
import { n } from './strings.ts';

function BrowserPush() {
  const { state, pending, error, known, enable, disable } = usePushState(useMe().data?.user.id);
  // What the last click met; else what is known to fail here, unless it works now or the state says it all.
  const failure = error ?? (state.kind === 'off' || state.kind === 'open' ? known : null);
  const canEnable = state.kind === 'ask' || state.kind === 'off';

  const tone =
    state.kind === 'on' ? 'ok' : state.kind === 'denied' || state.kind === 'open' ? 'warn' : 'muted';
  const help =
    state.kind === 'ask' || state.kind === 'off'
      ? n.offHelp
      : state.kind === 'on'
        ? n.onHelp
        : state.kind === 'open'
          ? n.openHelp
          : state.kind === 'denied'
            ? n.deniedHelp
            : state.kind === 'unsupported'
              ? n.unsupported
              : undefined;
  const word = state.kind === 'loading' ? k.loading : n.states[state.kind];

  return (
    <Group title={n.browserTitle}>
      <Row label={n.pushLabel} info={help}>
        <Status tone={tone} text>
          {word}
        </Status>
        {(canEnable || state.kind === 'open') && (
          <PrimaryButton onPress={() => enable()} isDisabled={pending}>
            {pending ? k.pending : failure ? pt.retry : n.enable}
          </PrimaryButton>
        )}
        {(state.kind === 'on' || state.kind === 'open') && (
          <TextButton onPress={() => disable()} isDisabled={pending}>
            {pending ? k.pending : n.disable}
          </TextButton>
        )}
      </Row>
      {failure && (
        <PushProblem failure={failure} open={state.kind === 'open'} alert={error !== null}>
          {failure.cause === 'brave' && <CopyBraveAddress />}
        </PushProblem>
      )}
      <HideContent />
    </Group>
  );
}

/** Réglages > Notifications: everything that notifies, in one place. */
export function NotificationsSection() {
  return (
    <Grid>
      <SourcesTable />
      <BrowserPush />
      <SoundGroup />
      <Badges />
      <QuietHoursGroup />
      <Vips />
      <MutedThreads />
    </Grid>
  );
}
