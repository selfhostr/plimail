import { useMe } from '../../app/api.ts';
import { ErrorText, Grid, Loading } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { DevicesGroup } from './DevicesGroup.tsx';
import { EventsGroup } from './EventsGroup.tsx';
import { PasskeysGroup } from './PasskeysGroup.tsx';
import { PasswordGroup } from './PasswordGroup.tsx';
import { SessionsGroup } from './SessionsGroup.tsx';
import { TokensGroup } from './TokensGroup.tsx';
import { TotpGroup } from './TotpGroup.tsx';

/** Réglages > Sécurité: password, two-factor, passkeys, active sessions, the mobile apps, the security log and API tokens. */
export function SecuritySection() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorText>{k.loadError}</ErrorText>;
  const { hasPassword, totpEnabled } = me.data.user;
  return (
    <Grid>
      <PasswordGroup hasPassword={hasPassword} />
      <TotpGroup enabled={totpEnabled} />
      <PasskeysGroup hasPassword={hasPassword} />
      <TokensGroup />
      <SessionsGroup />
      <DevicesGroup />
      <EventsGroup />
    </Grid>
  );
}
