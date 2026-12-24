import { useMe } from '../../app/api.ts';
import { Advanced, ErrorText, Grid, Group, Loading } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { ConnectPhone } from './ConnectPhone.tsx';
import { DeviceRows } from './DeviceRows.tsx';
import { LockGroup } from './LockGroup.tsx';
import { LoginGroup } from './LoginGroup.tsx';
import { PgpGroup } from './PgpGroup.tsx';
import { RecoveryGroup } from './RecoveryGroup.tsx';
import { SessionRows } from './SessionRows.tsx';
import { StillActingGroup } from './StillActingGroup.tsx';
import { sec } from './strings.ts';
import { TokensGroup } from './TokensGroup.tsx';

/** Réglages > Sécurité: what signs in, where it is signed in, the lock; then API tokens and OpenPGP keys. */
export function SecuritySection() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorText>{k.loadError}</ErrorText>;
  const { hasPassword, totpEnabled, hasLockPin } = me.data.user;
  return (
    <Grid>
      <LoginGroup hasPassword={hasPassword} totpEnabled={totpEnabled} />
      <RecoveryGroup hasPassword={hasPassword} />
      <Group title={sec.sessions.title} action={<ConnectPhone />}>
        <SessionRows>
          <DeviceRows />
        </SessionRows>
      </Group>
      <StillActingGroup />
      <LockGroup hasPin={hasLockPin} />
      <Advanced>
        <TokensGroup />
        <PgpGroup />
      </Advanced>
    </Grid>
  );
}
