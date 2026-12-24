import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { api } from '../../app/api.ts';
import { Group, List, Row, TextButton } from '../kit/Kit.tsx';
import { sec } from './strings.ts';

const t = sec.stillActing;

/** Where each kind is changed or removed. */
const PAGE = { forward: 'rules', public_link: 'calendar', reply_to: 'accounts', assistant: 'ai' } as const;

/**
 * What goes on acting for the user whatever they change: the forwards of their rules, the public calendar links, the
 * Reply-To of their aliases, their own assistant server. Nothing shows when there is none.
 */
export function StillActingGroup() {
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: ['auth.stillActing'],
    queryFn: ({ signal }) => api.call(route('auth.stillActing'), {}, { signal }),
    retry: false,
  });
  const items = list.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <Group title={t.title} hint={t.hint}>
      <List label={t.title}>
        {items.map((i) => (
          <li key={`${i.kind}:${i.name}:${i.target}`}>
            <Row label={t.kinds[i.kind]} hint={[i.name, i.target].filter(Boolean).join(' · ')}>
              <TextButton
                aria-label={`${t.open} : ${t.kinds[i.kind]}, ${i.name}`}
                onPress={() => void navigate({ to: '/settings/$section', params: { section: PAGE[i.kind] } })}
              >
                {t.open}
              </TextButton>
            </Row>
          </li>
        ))}
      </List>
    </Group>
  );
}
