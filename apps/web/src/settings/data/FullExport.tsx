import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { ErrorText, Row, Status, TextButton } from '../kit/Kit.tsx';
import { downloadFile } from './download.ts';
import { Controls, Progress, whyFailed } from './parts.tsx';
import { downloadPaths } from './routes.ts';
import { d } from './strings.ts';

const STORAGE_KEY = 'plimail.exportJob';

function remembered(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function remember(id: string | null) {
  try {
    if (id) localStorage.setItem(STORAGE_KEY, id);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the job still runs, it is just not found again after a reload */
  }
}

function size(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} Mo`;
  return `${(bytes / 1024 ** 3).toFixed(1)} Go`;
}

/** « Tout exporter »: a job the server runs, polled until the archive is ready. */
export function FullExport() {
  const qc = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(remembered);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () =>
      api.call(route('exports.start'), {
        body: { scopes: ['settings', 'contacts', 'calendar', 'rules'] },
      }),
    onSuccess: (job) => {
      remember(job.id);
      setJobId(job.id);
      qc.setQueryData(['exports.get', { id: job.id }], job);
    },
  });
  const job = useQuery({
    queryKey: ['exports.get', { id: jobId }],
    enabled: jobId !== null,
    retry: false,
    queryFn: ({ signal }) => api.call(route('exports.get'), { params: { id: jobId ?? '' } }, { signal }),
    refetchInterval: (q) =>
      q.state.data?.status === 'queued' || q.state.data?.status === 'running' ? 1500 : false,
  });
  const gone = job.isError;
  const j = gone ? undefined : job.data;
  const again = () => {
    remember(null);
    setJobId(null);
    setDownloadError(null);
    start.reset();
  };

  return (
    <>
      <Row label={d.allTitle} info={d.allHint}>
        <Controls>
          {(!jobId || gone) && (
            <TextButton isDisabled={start.isPending} onPress={() => start.mutate()}>
              {start.isPending ? d.allStarting : d.allStart}
            </TextButton>
          )}
          {j?.status === 'queued' && (
            <Status tone="busy" live>
              {d.allQueued}
            </Status>
          )}
          {j?.status === 'running' && (
            <Status tone="busy" text>
              {d.allRunning(j.progress)}
            </Status>
          )}
          {j?.status === 'ready' && (
            <Status tone="ok" live>
              {d.allReady(size(j.size))}
            </Status>
          )}
          {j?.status === 'failed' && (
            <Status tone="bad" live>
              {d.allFailed(j.error ?? '')}
            </Status>
          )}
          {j?.status === 'ready' && (
            <TextButton
              onPress={() => {
                setDownloadError(null);
                downloadFile(downloadPaths.archive(j.id), undefined, 'plimail-export.tar.gz').catch(() =>
                  setDownloadError(d.downloadFailed(d.allTitle)),
                );
              }}
            >
              {d.allDownload}
            </TextButton>
          )}
          {(j?.status === 'ready' || j?.status === 'failed') && (
            <TextButton onPress={again}>{d.allNew}</TextButton>
          )}
        </Controls>
      </Row>
      {(j?.status === 'queued' || j?.status === 'running') && (
        <Progress label={d.allProgressLabel} value={j.progress} />
      )}
      {start.isError && <ErrorText>{whyFailed(start.error)}</ErrorText>}
      {downloadError && <ErrorText>{downloadError}</ErrorText>}
      {gone && <ErrorText>{d.allFailed('')}</ErrorText>}
    </>
  );
}
