import type { AuthEvent, AuthEventFilter } from '@plimail/contract';
import { AUTH_EVENTS_EXPORT_MAX } from '@plimail/contract';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { z } from 'zod';
import { currentLanguage, formatNumber } from '../i18n/core.ts';
import { Segmented } from '../settings/Controls.tsx';
import { DownloadError, downloadFile } from '../settings/data/download.ts';
import {
  Empty,
  ErrorText,
  Group,
  kit,
  List,
  Loading,
  MenuButton,
  Note,
  Row,
  Status,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { adx } from './extra.ts';
import { isForbidden, useAuthEvents } from './queries.ts';
import { ad, dayTime } from './strings.ts';

type Event = z.infer<typeof AuthEvent>;
type Kind = keyof typeof ad.audit.filters;

const a = ad.audit;
const x = adx.audit;

/** « Connexion refusée », else the raw type with its underscores as spaces. */
export function eventLabel(type: string): string {
  return a.events[type] ?? type.replaceAll('_', ' ');
}

/** Midnight of a date field's day here, `days` later; null while the field is empty. */
export function midnight(date: string, days = 0): string | null {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d + days).toISOString();
}

/** What the server narrows by: the kind, and whole days in the reader's time zone. */
export function auditFilter(kind: Kind, from: string, to: string): AuthEventFilter {
  const [first, afterLast] = [midnight(from), midnight(to, 1)];
  return {
    ...(kind === 'all' ? {} : { kind }),
    ...(first ? { from: first } : {}),
    ...(afterLast ? { to: afterLast } : {}),
  };
}

/** Same filter as the list. A spreadsheet in English splits a CSV on commas, the others here on semicolons. */
function useDownload(filter: AuthEventFilter) {
  return useMutation({
    mutationFn: (format: 'csv' | 'json') =>
      downloadFile(
        '/api/admin/auth-events/export',
        { ...filter, format, separator: currentLanguage() === 'en' ? 'comma' : 'semicolon' },
        `plimail-audit.${format}`,
      ),
  });
}

function EventRow({ event: e }: { event: Event }) {
  const by = e.actor_username && e.actor_username !== e.username && (
    <>
      <span className={kit.column}>{a.by('')}</span>
      {e.actor_username}
    </>
  );
  return (
    <Row
      label={
        <>
          {eventLabel(e.event_type)}
          {e.username && <span className={s.who}>{e.username}</span>}
        </>
      }
      cells={[dayTime(e.created_at), by, e.ip]}
      hint={e.detail || undefined}
    >
      <Status tone={e.success ? 'ok' : 'bad'}>{e.success ? a.ok : a.failed}</Status>
    </Row>
  );
}

export function AuditSection({ onForbidden }: { onForbidden: () => void }) {
  const [kind, setKind] = useState<Kind>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filter = useMemo(() => auditFilter(kind, from, to), [kind, from, to]);
  const events = useAuthEvents(filter);
  const download = useDownload(filter);
  useEffect(() => {
    if (isForbidden(events.error)) onForbidden();
  }, [events.error, onForbidden]);
  const rows = events.data?.pages.flatMap((p) => p.events) ?? [];
  const total = events.data?.pages.at(-1)?.total ?? 0;
  const date = (label: string, value: string, onChange: (v: string) => void, limit: object) => (
    <label className={s.date}>
      {label}
      <input
        type="date"
        className={kit.input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...limit}
      />
    </label>
  );
  return (
    <>
      <div className={s.toolbar}>
        <Segmented<Kind>
          legend={a.filter}
          value={kind}
          options={(Object.keys(a.filters) as Kind[]).map((f) => ({ value: f, label: a.filters[f] }))}
          onChange={setKind}
        />
        <span className={s.dates}>
          {date(x.from, from, setFrom, { max: to || undefined })}
          {date(x.to, to, setTo, { min: from || undefined })}
        </span>
        {total > 0 &&
          (download.isPending ? (
            <TextButton isDisabled>{x.downloading}</TextButton>
          ) : (
            <MenuButton
              label={x.download}
              actions={[
                { id: 'csv', label: x.csv, onAction: () => download.mutate('csv') },
                { id: 'json', label: x.json, onAction: () => download.mutate('json') },
              ]}
            />
          ))}
      </div>
      <Group title={a.title} bare wide>
        {download.isError && (
          <ErrorText>
            {download.error instanceof DownloadError && download.error.status === 429 ? x.tooMany : x.failed}
          </ErrorText>
        )}
        {total > AUTH_EVENTS_EXPORT_MAX && <Note>{x.newest(formatNumber(AUTH_EVENTS_EXPORT_MAX))}</Note>}
        {events.isPending ? (
          <Loading />
        ) : events.isError ? (
          isForbidden(events.error) ? null : (
            <ErrorText>{k.loadError}</ErrorText>
          )
        ) : rows.length === 0 ? (
          <Empty>{a.none}</Empty>
        ) : (
          <List
            label={a.title}
            columns="minmax(280px, 2fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) auto"
            head={x.columns}
          >
            {rows.map((e) => (
              <li key={String(e.id)}>
                <EventRow event={e} />
              </li>
            ))}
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
    </>
  );
}
