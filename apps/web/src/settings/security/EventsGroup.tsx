import { route } from '@plimail/client';
import type { UserAuthEvent } from '@plimail/contract';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import { api } from '../../app/api.ts';
import { Empty, ErrorText, Group, List, Loading, Row, Status, TextButton } from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import { sec } from './strings.ts';

const t = sec.events;
const PAGE = 20;

type EventItem = z.infer<typeof UserAuthEvent>;

const label = (e: EventItem) => t.types[e.type] ?? t.other(e.type);

/** Réglages > Sécurité > Activité du compte: the user's own sign-ins and security changes, newest first. */
export function EventsGroup() {
  const list = useInfiniteQuery({
    queryKey: ['auth.events'],
    queryFn: ({ signal, pageParam }) =>
      api.call(
        route('auth.events'),
        { query: { limit: String(PAGE), ...(pageParam ? { before: pageParam } : {}) } },
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.events.length < PAGE ? undefined : last.events.at(-1)?.at),
    retry: false,
  });
  const events = list.data?.pages.flatMap((p) => p.events) ?? [];
  return (
    <Group title={t.title} bare wide>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : events.length === 0 ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <>
          <List label={t.listLabel} columns="minmax(240px, 1.4fr) minmax(0, 1fr) minmax(0, 1fr) auto">
            {events.map((e) => (
              <li key={e.id}>
                <Row label={label(e)} cells={[e.ip, ago(e.at)]}>
                  {!e.success && <Status tone="warn">{t.failed}</Status>}
                </Row>
              </li>
            ))}
          </List>
          {list.hasNextPage && (
            <TextButton isDisabled={list.isFetchingNextPage} onPress={() => void list.fetchNextPage()}>
              {list.isFetchingNextPage ? k.pending : t.more}
            </TextButton>
          )}
        </>
      )}
    </Group>
  );
}
