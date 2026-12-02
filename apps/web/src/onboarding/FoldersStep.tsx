import { ApiError, route } from '@plimail/client';
import { Button, IconFolder, Skeleton } from '@plimail/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Folder } from '../app/api.ts';
import { folderLabel } from '../shell/folders.ts';
import { t } from '../strings.ts';
import { setSyncedFolders } from './contract.ts';
import s from './Onboarding.module.css';

/** How many times the list may come back empty (the server is still reading it) before saying so. */
const EMPTY_POLLS = 10;

/**
 * The folders of the new account, all ticked. The account's first folder sync runs while the user reads
 * this page, so an empty list is polled for a while instead of being taken as final.
 */
export function FoldersStep({
  accountId,
  onDone,
}: {
  accountId: string;
  onDone: (result: { unsupported: boolean }) => void;
}) {
  const key = ['mail.listFolders', { id: accountId }];
  const queryClient = useQueryClient();
  const folders = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.call(route('mail.listFolders'), { params: { id: accountId } }, { signal }),
    refetchInterval: (q) =>
      (q.state.data?.length ?? 0) === 0 && q.state.dataUpdateCount < EMPTY_POLLS ? 1500 : false,
  });
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const list = (folders.data ?? []).filter((f: Folder) => !f.no_select);
  const searching =
    folders.isPending ||
    (list.length === 0 && (queryClient.getQueryState(key)?.dataUpdateCount ?? 0) < EMPTY_POLLS);
  const save = useMutation({
    mutationFn: async () => {
      const paths = list.filter((f) => !off.has(f.path)).map((f) => f.path);
      try {
        await api.call(setSyncedFolders, { params: { id: accountId }, body: { paths } });
        return { unsupported: false };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { unsupported: true };
        throw err;
      }
    },
    onSuccess: onDone,
  });
  const none = list.length > 0 && off.size >= list.length;
  return (
    <div className={s.form}>
      <p className={s.notice}>{t.onboarding.foldersHint}</p>
      {folders.isError ? (
        <div role="alert">
          <p className={s.error}>{t.onboarding.foldersError}</p>
          <Button onPress={() => void folders.refetch()}>{t.state.retry}</Button>
        </div>
      ) : searching ? (
        <div role="status" aria-label={t.onboarding.foldersSearching} className={s.skeletons}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} width={i % 2 ? 160 : 220} />
          ))}
        </div>
      ) : list.length === 0 ? (
        <p className={s.notice}>{t.onboarding.foldersEmpty}</p>
      ) : (
        <ul className={s.folders} aria-label={t.onboarding.folders}>
          {list.map((f) => (
            <li key={f.id}>
              <label className={s.folder}>
                <input
                  type="checkbox"
                  checked={!off.has(f.path)}
                  onChange={(e) =>
                    setOff((cur) => {
                      const next = new Set(cur);
                      if (e.target.checked) next.delete(f.path);
                      else next.add(f.path);
                      return next;
                    })
                  }
                />
                <IconFolder size="sm" />
                {folderLabel(f)}
              </label>
            </li>
          ))}
        </ul>
      )}
      {none && <p className={s.error}>{t.onboarding.foldersNone}</p>}
      {save.isError && (
        <p role="alert" className={s.error}>
          {t.onboarding.foldersSaveError}
        </p>
      )}
      <div className={s.actions}>
        <Button
          variant="primary"
          isDisabled={save.isPending || searching || none || list.length === 0}
          onPress={() => save.mutate()}
        >
          {t.onboarding.next}
        </Button>
        {(save.isError || list.length === 0) && !searching && (
          <Button onPress={() => onDone({ unsupported: false })}>{t.onboarding.skipChoice}</Button>
        )}
      </div>
    </div>
  );
}
