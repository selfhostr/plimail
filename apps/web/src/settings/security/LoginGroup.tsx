import { useNavigate } from '@tanstack/react-router';
import { Group, Row, TextButton } from '../kit/Kit.tsx';
import { PasskeyRows } from './PasskeysGroup.tsx';
import { PasswordRows } from './PasswordGroup.tsx';
import { sec } from './strings.ts';
import { TotpRows } from './TotpGroup.tsx';

/** Password, two-factor, recovery codes and passkeys: everything that signs you in, then what happened with it. */
export function LoginGroup({ hasPassword, totpEnabled }: { hasPassword: boolean; totpEnabled: boolean }) {
  const navigate = useNavigate();
  return (
    <Group title={sec.login.title}>
      <PasswordRows hasPassword={hasPassword} />
      <TotpRows enabled={totpEnabled} />
      <PasskeyRows hasPassword={hasPassword} />
      <Row label={sec.events.title}>
        <TextButton
          aria-label={`${sec.events.open} : ${sec.events.title}`}
          onPress={() => void navigate({ to: '/settings/security/journal' })}
        >
          {sec.events.open}
        </TextButton>
      </Row>
    </Group>
  );
}
