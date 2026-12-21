import { Group } from '../kit/Kit.tsx';
import { PasskeyRows } from './PasskeysGroup.tsx';
import { PasswordRows } from './PasswordGroup.tsx';
import { sec } from './strings.ts';
import { TotpRows } from './TotpGroup.tsx';

/** Password, authenticator app, recovery codes and passkeys: everything that signs you in, in one card. */
export function LoginGroup({ hasPassword, totpEnabled }: { hasPassword: boolean; totpEnabled: boolean }) {
  return (
    <Group title={sec.login.title}>
      <PasswordRows hasPassword={hasPassword} />
      <TotpRows enabled={totpEnabled} />
      <PasskeyRows hasPassword={hasPassword} />
    </Group>
  );
}
