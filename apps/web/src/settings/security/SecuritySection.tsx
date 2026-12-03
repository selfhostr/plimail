import { useMe } from '../../app/api.ts';
import { ErrorText, Grid, Loading } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { DevicesGroup } from './DevicesGroup.tsx';
import { EventsGroup } from './EventsGroup.tsx';
import { LockGroup } from './LockGroup.tsx';
import { PasskeysGroup } from './PasskeysGroup.tsx';
import { PasswordGroup } from './PasswordGroup.tsx';
import { PgpGroup } from './PgpGroup.tsx';
import { PhonesGroup } from './PhonesGroup.tsx';
import { SessionsGroup } from './SessionsGroup.tsx';
import { TokensGroup } from './TokensGroup.tsx';
import { TotpGroup } from './TotpGroup.tsx';

/** Réglages > Sécurité: password, two-factor, passkeys, active sessions, the mobile apps, OpenPGP keys, the security log and API tokens. */
export function SecuritySection() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorText>{k.loadError}</ErrorText>;
  const { hasPassword, totpEnabled, hasLockPin } = me.data.user;
  return (
    <Grid>
      <PasswordGroup hasPassword={hasPassword} />
      <TotpGroup enabled={totpEnabled} hasPassword={hasPassword} />
      <PasskeysGroup hasPassword={hasPassword} />
      <LockGroup hasPin={hasLockPin} />
      <TokensGroup />
      <PgpGroup />
      <PhonesGroup />
      <SessionsGroup />
      <DevicesGroup />
      <EventsGroup />
    </Grid>
  );
}
