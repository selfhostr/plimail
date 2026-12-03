import { route } from '@plimail/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Grid,
  Group,
  List,
  Loading,
  Row,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import s from './Advanced.module.css';
import { a } from './strings.ts';

function Version() {
  const version = useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
  });
  const update = useQuery({
    queryKey: ['system.update'],
    queryFn: ({ signal }) => api.call(route('system.update'), {}, { signal }),
  });
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const u = update.data;
  const safeUrl = u?.url?.startsWith('https://') ? u.url : null;
  return (
    <Group title={a.versionTitle}>
      <Row label={a.version} hint={a.versionHint}>
        <span className={s.mono}>
          {version.data
            ? `${version.data.version} (${version.data.sha})`
            : version.isError
              ? a.versionUnknown
              : k.loading}
        </span>
      </Row>
      <Row label={a.update} hint={a.updateHint}>
        {u && (
          <Status tone={u.updateAvailable ? 'warn' : u.disabled || u.latest === null ? 'muted' : 'ok'}>
            {u.disabled
              ? a.disabled
              : u.updateAvailable
                ? a.available(u.latest ?? '')
                : u.latest === null
                  ? a.unknownLatest
                  : a.upToDate}
          </Status>
        )}
        {safeUrl && u?.updateAvailable && (
          <a href={safeUrl} target="_blank" rel="noopener noreferrer" className={s.link}>
            {a.release}
          </a>
        )}
        {checkedAt && !update.isFetching && (
          <Status tone="muted" live>
            {a.checkedAt(checkedAt)}
          </Status>
        )}
        <TextButton
          // The answer is often the same "À jour" as before: the time says the check did happen.
          onPress={() => void update.refetch().then(() => setCheckedAt(new Date()))}
          isDisabled={update.isFetching}
        >
          {update.isFetching ? a.checking : a.check}
        </TextButton>
      </Row>
      {update.isError && <ErrorText>{a.updateError}</ErrorText>}
    </Group>
  );
}

function SyncNow() {
  const all = useMutation({ mutationFn: () => api.call(route('mail.syncNow'), { body: {} }) });
  const folders = useMutation({ mutationFn: () => api.call(route('mail.syncFolders'), { body: {} }) });
  return (
    <Group title={a.syncTitle}>
      <Row label={a.syncAll} hint={a.syncAllHint}>
        {all.isSuccess && (
          <Status tone="ok" live>
            {a.started}
          </Status>
        )}
        <TextButton onPress={() => all.mutate()} isDisabled={all.isPending}>
          {all.isPending ? k.pending : a.syncAllAction}
        </TextButton>
      </Row>
      <Row label={a.syncFolders} hint={a.syncFoldersHint}>
        {folders.isSuccess && (
          <Status tone="ok" live>
            {a.started}
          </Status>
        )}
        <TextButton onPress={() => folders.mutate()} isDisabled={folders.isPending}>
          {folders.isPending ? k.pending : a.syncFoldersAction}
        </TextButton>
      </Row>
      {(all.isError || folders.isError) && <ErrorText>{a.actionError}</ErrorText>}
    </Group>
  );
}

type Result = Record<string, 'started' | 'running'>;

function SearchIndex() {
  const accounts = useQuery({
    queryKey: ['accounts.list'],
    queryFn: ({ signal }) => api.call(route('accounts.list'), {}, { signal }),
  });
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null);
  const [results, setResults] = useState<Result>({});
  const reindex = useMutation({
    mutationFn: (id: string) => api.call(route('accounts.reindex'), { params: { id } }),
    onSuccess: (r, id) => {
      setResults((prev) => ({ ...prev, [id]: r.alreadyRunning ? 'running' : 'started' }));
      setAsking(null);
    },
  });

  return (
    <Group title={a.indexTitle} hint={a.indexHint} wide>
      {accounts.isPending && <Loading />}
      {accounts.isError && <ErrorText>{k.loadError}</ErrorText>}
      {accounts.data?.length === 0 && <Empty>{a.indexEmpty}</Empty>}
      {accounts.data && accounts.data.length > 0 && (
        <List label={a.listLabel}>
          {accounts.data.map((acc) => (
            <li key={acc.id}>
              <Row label={acc.name} hint={acc.email_address}>
                {results[acc.id] && (
                  <Status tone={results[acc.id] === 'running' ? 'busy' : 'ok'}>
                    {results[acc.id] === 'running' ? a.alreadyRunning : a.rebuildStarted}
                  </Status>
                )}
                <TextButton
                  aria-label={a.rebuildLabel(acc.name)}
                  onPress={() => {
                    reindex.reset();
                    setAsking({ id: acc.id, name: acc.name });
                  }}
                >
                  {a.rebuild}
                </TextButton>
              </Row>
            </li>
          ))}
        </List>
      )}
      <ConfirmDialog
        open={asking !== null}
        title={a.confirmTitle}
        body={a.confirmBody(asking?.name ?? '')}
        confirmLabel={a.confirm}
        pending={reindex.isPending}
        error={reindex.isError ? a.failed : null}
        onConfirm={() => asking && reindex.mutate(asking.id)}
        onCancel={() => setAsking(null)}
      />
    </Group>
  );
}

/** Réglages > Avancé. */
export function AdvancedSection() {
  return (
    <Grid>
      <Version />
      <SyncNow />
      <SearchIndex />
    </Grid>
  );
}
