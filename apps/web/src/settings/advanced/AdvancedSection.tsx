import { route } from '@plimail/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { Select } from '../Controls.tsx';
import { ConfirmDialog, ErrorText, Grid, Group, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { DiagnosticsRows } from '../system/DiagnosticsRows.tsx';
import s from './Advanced.module.css';
import { a } from './strings.ts';

/** Whether a newer version is out: a row of the page « À propos ». */
export function Updates() {
  const update = useQuery({
    queryKey: ['system.update'],
    queryFn: ({ signal }) => api.call(route('system.update'), {}, { signal }),
  });
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const u = update.data;
  const safeUrl = u?.url?.startsWith('https://') ? u.url : null;
  return (
    <>
      <Row label={a.update}>
        {u && (
          <Status tone={u.updateAvailable ? 'warn' : u.disabled || u.latest === null ? 'muted' : 'ok'} text>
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
    </>
  );
}

function SyncNow() {
  const all = useMutation({ mutationFn: () => api.call(route('mail.syncNow'), { body: {} }) });
  const folders = useMutation({ mutationFn: () => api.call(route('mail.syncFolders'), { body: {} }) });
  return (
    <>
      <Row label={a.syncAll}>
        {all.isSuccess && (
          <Status tone="ok" live>
            {a.started}
          </Status>
        )}
        <TextButton onPress={() => all.mutate()} isDisabled={all.isPending}>
          {all.isPending ? k.pending : a.syncAllAction}
        </TextButton>
      </Row>
      <Row label={a.syncFolders}>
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
    </>
  );
}

type Result = Record<string, 'started' | 'running'>;

/** Search misses mail: everything of one account is read again. */
function SearchIndex() {
  const accounts = useQuery({
    queryKey: ['accounts.list'],
    queryFn: ({ signal }) => api.call(route('accounts.list'), {}, { signal }),
  });
  const [picked, setPicked] = useState('');
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null);
  const [results, setResults] = useState<Result>({});
  const reindex = useMutation({
    mutationFn: (id: string) => api.call(route('accounts.reindex'), { params: { id } }),
    onSuccess: (r, id) => {
      setResults((prev) => ({ ...prev, [id]: r.alreadyRunning ? 'running' : 'started' }));
      setAsking(null);
    },
  });

  const list = accounts.data ?? [];
  const acc = list.find((x) => x.id === picked) ?? list[0];
  const result = acc && results[acc.id];
  return (
    <>
      <Row label={a.indexTitle} hint={accounts.data?.length === 0 ? a.indexEmpty : undefined}>
        {result && (
          <Status tone={result === 'running' ? 'busy' : 'ok'} live>
            {result === 'running' ? a.alreadyRunning : a.rebuildStarted}
          </Status>
        )}
        {acc && list.length > 1 && (
          <Select
            aria-label={a.indexAccount}
            value={acc.id}
            options={list.map((x) => ({ value: x.id, label: x.name }))}
            onChange={setPicked}
          />
        )}
        <TextButton
          aria-label={acc && a.rebuildLabel(acc.name)}
          isDisabled={!acc}
          onPress={() => {
            if (!acc) return;
            reindex.reset();
            setAsking({ id: acc.id, name: acc.name });
          }}
        >
          {a.rebuild}
        </TextButton>
      </Row>
      {accounts.isError && <ErrorText>{k.loadError}</ErrorText>}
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
    </>
  );
}

/** Réglages > Aide et à propos > En cas de problème: what to try when mail is missing, then what to send with a report. */
export function AdvancedSection() {
  return (
    <Grid>
      <Group title={t.parts.advanced}>
        <SyncNow />
        <SearchIndex />
        <DiagnosticsRows />
      </Group>
    </Grid>
  );
}
