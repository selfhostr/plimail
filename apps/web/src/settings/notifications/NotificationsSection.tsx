import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, useMe } from '../../app/api.ts';
import { AppBadge } from '../../pwa/AppBadge.tsx';
import { HideContent } from '../../pwa/HideContent.tsx';
import { ErrorText, Grid, Group, PrimaryButton, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { usePushState } from './pushStore.ts';
import { AccountRules, MutedThreads, QuietHoursGroup, Vips } from './Rules.tsx';
import { SoundGroup } from './Sound.tsx';
import { n } from './strings.ts';

function BrowserPush() {
  const { state, pending, error: code, enable, disable } = usePushState(useMe().data?.user.id);
  const error = code
    ? {
        blocked: n.blocked,
        not_configured: n.notConfigured,
        other: n.enableError,
        disable: n.disableError,
      }[code]
    : null;

  const tone = state.kind === 'on' ? 'ok' : state.kind === 'denied' ? 'warn' : 'muted';
  const help =
    state.kind === 'ask' || state.kind === 'off'
      ? n.offHelp
      : state.kind === 'on'
        ? n.onHelp
        : state.kind === 'denied'
          ? n.deniedHelp
          : state.kind === 'unsupported'
            ? n.unsupported
            : undefined;
  const word = state.kind === 'loading' ? k.loading : n.states[state.kind];

  return (
    <Group title={n.browserTitle}>
      <Row label={n.pushLabel} info={help}>
        <Status tone={tone}>{word}</Status>
        {(state.kind === 'ask' || state.kind === 'off') && (
          <PrimaryButton onPress={() => enable()} isDisabled={pending}>
            {pending ? k.pending : n.enable}
          </PrimaryButton>
        )}
        {state.kind === 'on' && (
          <TextButton onPress={() => disable()} isDisabled={pending}>
            {pending ? k.pending : n.disable}
          </TextButton>
        )}
      </Row>
      {error && <ErrorText>{error}</ErrorText>}
    </Group>
  );
}

/** Muting an account is the account's own flag; its folders are the rules' business (`Rules.tsx`). */
function PerAccount() {
  const queryClient = useQueryClient();
  const mute = useMutation({
    mutationFn: (v: { id: string; muted: boolean }) =>
      api.call(route('accounts.update'), { params: { id: v.id }, body: { notifications_muted: v.muted } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }),
  });
  return <AccountRules onMute={(id, muted) => mute.mutate({ id, muted })} muteError={mute.isError} />;
}

/** Réglages > Notifications. */
export function NotificationsSection() {
  return (
    <Grid>
      <BrowserPush />
      <SoundGroup />
      <HideContent />
      <AppBadge />
      <PerAccount />
      <Vips />
      <QuietHoursGroup />
      <MutedThreads />
    </Grid>
  );
}
