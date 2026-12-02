import type { AuthEvent } from '@plimail/contract';
import { useEffect, useMemo, useState } from 'react';
import type { z } from 'zod';
import { Segmented } from '../settings/Controls.tsx';
import { Empty, ErrorText, Group, List, Loading, Row, Status, TextButton } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { isForbidden, useAuthEvents } from './queries.ts';
import { ad, dayTime } from './strings.ts';

type Event = z.infer<typeof AuthEvent>;
type Filter = keyof typeof ad.audit.filters;

const a = ad.audit;

export function keep(e: Event, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'failed') return !e.success;
  const admin = e.event_type.startsWith('admin_');
  return filter === 'admin' ? admin : !admin;
}

/** « Connexion refusée », else the raw type with its underscores as spaces. */
export function eventLabel(type: string): string {
  return a.events[type] ?? type.replaceAll('_', ' ');
}

export function AuditSection({ onForbidden }: { onForbidden: () => void }) {
  const events = useAuthEvents();
  const [filter, setFilter] = useState<Filter>('all');
  useEffect(() => {
    if (isForbidden(events.error)) onForbidden();
  }, [events.error, onForbidden]);
  const rows = useMemo(
    () => (events.data?.pages.flatMap((p) => p.events) ?? []).filter((e) => keep(e, filter)),
    [events.data, filter],
  );
  return (
    <Group
      title={a.title}
      wide
      action={
        <Segmented<Filter>
          legend={a.filter}
          value={filter}
          options={(Object.keys(a.filters) as Filter[]).map((f) => ({ value: f, label: a.filters[f] }))}
          onChange={setFilter}
        />
      }
    >
      {events.isPending ? (
        <Loading />
      ) : events.isError ? (
        isForbidden(events.error) ? null : (
          <ErrorText>{k.loadError}</ErrorText>
        )
      ) : rows.length === 0 ? (
        <Empty>{a.none}</Empty>
      ) : (
        <List label={a.title}>
          {rows.map((e) => {
            const who = e.username ?? '—';
            const by = e.actor_username && e.actor_username !== e.username ? a.by(e.actor_username) : null;
            return (
              <li key={String(e.id)}>
                <Row
                  label={
                    <>
                      {eventLabel(e.event_type)}
                      <span className={s.who}>{who}</span>
                    </>
                  }
                  hint={[dayTime(e.created_at), by, e.ip].filter(Boolean).join(' · ')}
                >
                  <Status tone={e.success ? 'ok' : 'bad'}>{e.success ? a.ok : a.failed}</Status>
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {events.hasNextPage && (
        <div className={s.more}>
          <TextButton onPress={() => void events.fetchNextPage()} isDisabled={events.isFetchingNextPage}>
            {events.isFetchingNextPage ? k.pending : a.more}
          </TextButton>
        </div>
      )}
    </Group>
  );
}
