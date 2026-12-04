import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useAccounts } from '../../app/api.ts';
import { pageErrors } from '../../app/pageErrors.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import { useSyncStatus } from '../../syncstatus/queries.ts';
import { ErrorText, Group, Loading, PrimaryButton, TextButton } from '../kit/Kit.tsx';
import { buildReport, type ReportAccount } from './diagnostics.ts';
import { y } from './strings.ts';

/** Réglages > Système: the report to paste into a bug report, built when asked, copyable. */
export function DiagnosticsGroup() {
  const accounts = useAccounts();
  const sync = useSyncStatus();
  const version = useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
    retry: false,
  });
  const [report, setReport] = useState<string | null>(null);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);

  const ready = !accounts.isPending && !version.isPending;
  const make = () => {
    const list: ReportAccount[] = (accounts.data ?? []).map((a) => {
      const e = sync.map.byAccount[a.id];
      return {
        name: a.name,
        host: a.imap_host,
        enabled: a.enabled,
        lastSync: a.last_sync,
        syncError: a.sync_error,
        syncErrorCode: a.sync_error_code,
        ...(e
          ? {
              engine: {
                state: e.state,
                mode: e.mode,
                connected: e.connected,
                idling: e.idling,
                recentErrors: e.recentErrors,
              },
            }
          : {}),
      };
    });
    setCopied(null);
    setReport(
      buildReport({
        generatedAt: new Date().toISOString(),
        webVersion: WEB_VERSION,
        server: version.data ?? null,
        userAgent: navigator.userAgent,
        language: navigator.language,
        accounts: list,
        pageErrors: [...pageErrors()],
      }),
    );
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report ?? '');
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  };

  return (
    <Group title={y.diagTitle} info={y.diagInfo} wide>
      {!ready ? (
        <Loading />
      ) : (
        <div>
          <TextButton onPress={make}>{report ? y.diagRefresh : y.diagMake}</TextButton>
        </div>
      )}
      {report !== null && (
        <>
          <textarea
            readOnly
            aria-label={y.diagTitle}
            value={report}
            rows={14}
            style={{ width: '100%', font: '12px/1.5 var(--font-mono, monospace)' }}
            onFocus={(e) => e.currentTarget.select()}
          />
          <div>
            <PrimaryButton onPress={() => void copy()}>{y.diagCopy}</PrimaryButton>
          </div>
          {copied === 'ok' && <span role="status">{y.diagCopied}</span>}
          {copied === 'failed' && <ErrorText>{y.diagCopyFailed}</ErrorText>}
        </>
      )}
    </Group>
  );
}
