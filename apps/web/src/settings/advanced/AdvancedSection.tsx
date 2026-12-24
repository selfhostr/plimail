import { route } from '@plimail/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { Select } from '../Controls.tsx';
import { ConfirmDialog, ErrorText, Group, kit, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { DiagnosticsRows } from '../system/DiagnosticsRows.tsx';
import { a } from './strings.ts';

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
  const [asking, setAsking] = useState(false);
  const [results, setResults] = useState<Result>({});
  const reindex = useMutation({
    mutationFn: (id: string) => api.call(route('accounts.reindex'), { params: { id } }),
    onSuccess: (r, id) => {
      setResults((prev) => ({ ...prev, [id]: r.alreadyRunning ? 'running' : 'started' }));
      setAsking(false);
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
        <TextButton
          aria-label={a.indexTitle}
          isDisabled={!acc}
          onPress={() => {
            reindex.reset();
            setAsking(true);
          }}
        >
          {a.rebuild}
        </TextButton>
      </Row>
      {accounts.isError && <ErrorText>{k.loadError}</ErrorText>}
      <ConfirmDialog
        open={asking && !!acc}
        title={a.confirmTitle}
        body={a.confirmBody(acc?.name ?? '')}
        confirmLabel={a.confirm}
        pending={reindex.isPending}
        error={reindex.isError ? a.failed : null}
        onConfirm={() => acc && reindex.mutate(acc.id)}
        onCancel={() => setAsking(false)}
      >
        {acc && list.length > 1 && (
          <div className={kit.field}>
            <span className={kit.fieldLabel}>{a.indexAccount}</span>
            <Select
              aria-label={a.indexAccount}
              value={acc.id}
              options={list.map((x) => ({ value: x.id, label: x.name }))}
              onChange={setPicked}
            />
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

/** Réglages > Aide et à propos > En cas de problème: what to try when mail is missing, then what to send with a report. */
export function AdvancedSection() {
  return (
    <Group title={t.parts.advanced} at="advanced">
      <SyncNow />
      <SearchIndex />
      <DiagnosticsRows />
    </Group>
  );
}
