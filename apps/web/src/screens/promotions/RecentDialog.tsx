// The question of the activation (specs/api/promotions.md#promotionsrecent): the mail of the last 30 days that would be
// filed, counted and listed before anything moves, then the progress.
import { route } from '@plimail/client';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../../app/api.ts';
import { ErrorText, Loading, Panel, PrimaryButton, TextButton } from '../../settings/kit/Kit.tsx';
import { refusalText } from './correct.ts';
import { MailList } from './MailList.tsx';
import s from './Promotions.module.css';
import { run, runKey, useRuns } from './runs.ts';
import { pm } from './strings.ts';

export const recentQuery = (accountId: string) => ({
  queryKey: ['promotions.recent', accountId],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api.call(route('promotions.recent'), { params: { accountId } }, { signal }),
  staleTime: 0,
  gcTime: 0,
  retry: false,
});

export function RecentDialog({ accountIds, onClose }: { accountIds: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const recent = useQueries({ queries: accountIds.map(recentQuery) });
  const runs = useRuns();
  const started = accountIds.flatMap((id) => runs.get(runKey('file', id)) ?? []);
  const loading = recent.some((r) => r.isPending);
  const failed = recent.find((r) => r.isError);
  const count = recent.reduce((n, r) => n + (r.data?.count ?? 0), 0);
  const messages = recent.flatMap((r) => r.data?.messages ?? []);
  const nothing = !loading && !failed && count === 0 && started.length === 0;
  useEffect(() => {
    if (nothing) onClose();
  }, [nothing, onClose]);
  if (nothing) return null;

  const busy = started.some((r) => r.busy);
  const done = started.reduce((n, r) => n + r.done, 0);
  const total = started.reduce((n, r) => n + r.total, 0);
  const left = started.reduce((n, r) => n + r.left, 0);
  const error = started.find((r) => r.error)?.error;

  const fileAll = async () => {
    // One account after the other: each request is a batch of moves on its mail server.
    for (const [i, id] of accountIds.entries()) {
      const n = recent[i]?.data?.count ?? 0;
      if (n > 0) await run(qc, 'file', id, n);
    }
  };

  return (
    <Panel open title={pm.setting} onClose={onClose}>
      {loading ? (
        <Loading />
      ) : failed ? (
        <ErrorText>{refusalText(failed.error)}</ErrorText>
      ) : started.length > 0 ? (
        <>
          <p role="status" className={s.note}>
            {busy ? pm.filing(done, total) : pm.filed(done)}
          </p>
          {!busy && left > 0 ? <ErrorText>{pm.fileLeft(left)}</ErrorText> : null}
          {error ? <ErrorText>{error}</ErrorText> : null}
        </>
      ) : (
        <>
          <p className={s.note}>{pm.askRecent(count)}</p>
          {count > messages.length ? <p className={s.note}>{pm.recentShown(messages.length)}</p> : null}
          <MailList messages={messages} label={pm.askRecent(count)} />
          <div className={s.actions}>
            <TextButton onPress={onClose}>{pm.leave}</TextButton>
            <PrimaryButton onPress={() => void fileAll()}>{pm.file}</PrimaryButton>
          </div>
        </>
      )}
    </Panel>
  );
}
