import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { ErrorText, Group, Loading, Row, Status } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { sec } from './strings.ts';

const t = sec.tokens;

/** The contract answers « off » on this version: the state is shown, nothing can be created. */
export function TokensGroup() {
  const tokens = useQuery({
    queryKey: ['apiTokens.list'],
    queryFn: ({ signal }) => api.call(route('apiTokens.list'), {}, { signal }),
  });
  return (
    <Group title={t.title}>
      {tokens.isPending ? (
        <Loading />
      ) : tokens.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : (
        <Row label={t.label} hint={t.hint}>
          <Status tone="muted">{t.off}</Status>
        </Row>
      )}
    </Group>
  );
}
