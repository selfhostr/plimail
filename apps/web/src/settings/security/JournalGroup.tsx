import { useNavigate } from '@tanstack/react-router';
import { Group, Row, TextButton } from '../kit/Kit.tsx';
import { sec } from './strings.ts';

const t = sec.events;

/** Réglages > Sécurité: the way into the security log, which is a page of its own (`/settings/security/journal`). */
export function JournalGroup() {
  const navigate = useNavigate();
  return (
    <Group title={t.title} wide>
      <Row label={t.title} hint={t.row}>
        <TextButton onPress={() => void navigate({ to: '/settings/security/journal' })}>{t.open}</TextButton>
      </Row>
    </Group>
  );
}
