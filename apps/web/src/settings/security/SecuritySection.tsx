import { useMe } from '../../app/api.ts';
import { pgp } from '../../pgp/strings.ts';
import { DataGroup } from '../data/DataSection.tsx';
import { ErrorText, Group, Groups, Loading, Manage } from '../kit/Kit.tsx';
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

/** Réglages > Sécurité et données: what signs in, where it is signed in, how to get back in, the lock, the keys, then what is the user's own. */
export function SecuritySection() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorText>{k.loadError}</ErrorText>;
  const { hasPassword, totpEnabled, hasLockPin } = me.data.user;
  return (
    <Groups>
      <LoginGroup hasPassword={hasPassword} totpEnabled={totpEnabled} />
      <Group title={sec.sessions.title} action={<ConnectPhone />}>
        <SessionRows>
          <DeviceRows />
        </SessionRows>
      </Group>
      <RecoveryGroup hasPassword={hasPassword} />
      <LockGroup hasPin={hasLockPin} />
      <StillActingGroup />
      <Group title={k.advanced}>
        <Manage label={pgp.settings.row} button={k.open}>
          <PgpGroup />
        </Manage>
        <Manage label={sec.tokens.title} button={k.open}>
          <TokensGroup />
        </Manage>
      </Group>
      <DataGroup />
    </Groups>
  );
}
