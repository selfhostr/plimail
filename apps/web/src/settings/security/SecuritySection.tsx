import { useMe } from '../../app/api.ts';
import { ErrorText, Grid, Loading } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { DevicesGroup } from './DevicesGroup.tsx';
import { JournalGroup } from './JournalGroup.tsx';
import { LockGroup } from './LockGroup.tsx';
import { LoginGroup } from './LoginGroup.tsx';
import { PgpGroup } from './PgpGroup.tsx';
import { PhonesGroup } from './PhonesGroup.tsx';
import { SessionsGroup } from './SessionsGroup.tsx';
import { TokensGroup } from './TokensGroup.tsx';

/** Réglages > Sécurité: password, two-factor, passkeys, active sessions, the mobile apps, OpenPGP keys, the security log and API tokens. */
export function SecuritySection() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorText>{k.loadError}</ErrorText>;
  const { hasPassword, totpEnabled, hasLockPin } = me.data.user;
  return (
    <Grid>
      <PhonesGroup />
      <LoginGroup hasPassword={hasPassword} totpEnabled={totpEnabled} />
      <LockGroup hasPin={hasLockPin} />
      <TokensGroup />
      <PgpGroup />
      <SessionsGroup />
      <DevicesGroup />
      <JournalGroup />
    </Grid>
  );
}
