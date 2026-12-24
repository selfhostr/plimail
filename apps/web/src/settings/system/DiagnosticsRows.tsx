import { route } from '@plimail/client';
import { cx } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useAccounts } from '../../app/api.ts';
import { pageErrors } from '../../app/pageErrors.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import { useSyncStatus } from '../../syncstatus/queries.ts';
import { ErrorText, kit, Panel, PrimaryButton, Row, Status, TextButton } from '../kit/Kit.tsx';
import { accountRef, buildReport, newSalt, providerLabel, type ReportAccount } from './diagnostics.ts';
import { y } from './strings.ts';

/** The report to paste into a bug report, built when asked, copyable. */
export function DiagnosticsRows() {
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
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    const salt = newSalt();
    // The server half is best effort: without it the browser half is still worth pasting.
    const serverReport = await api.call(route('diagnostics.report'), { body: { salt } }).catch(() => null);
    const rows = accounts.data ?? [];
    const list: ReportAccount[] = await Promise.all(
      rows.map(async (a) => {
        const e = sync.map.byAccount[a.id];
        return {
          ref: await accountRef(salt, a.id).catch(() => null),
          provider: providerLabel(a.imap_host, a.oauth_provider),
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
      }),
    );
    setCopied(null);
    setReport(
      buildReport({
        generatedAt: new Date().toISOString(),
        webVersion: WEB_VERSION,
        server: version.data ?? null,
        serverReport,
        hide: rows.flatMap((a) => [a.name, a.imap_host ?? '']),
        userAgent: navigator.userAgent,
        language: navigator.language,
        accounts: list,
        pageErrors: [...pageErrors()],
      }),
    );
    setBusy(false);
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
    <>
      <Row label={y.diagTitle} hint={y.diagInfo}>
        <TextButton onPress={() => void make()} isDisabled={busy || !ready}>
          {y.diagMake}
        </TextButton>
      </Row>
      <Panel open={report !== null} title={y.diagTitle} onClose={() => setReport(null)} groups>
        <textarea
          readOnly
          aria-label={y.diagTitle}
          className={cx(kit.textarea, kit.mono)}
          value={report ?? ''}
          rows={14}
          onFocus={(e) => e.currentTarget.select()}
        />
        <div className={kit.formActions}>
          {copied === 'ok' && (
            <Status tone="ok" live>
              {y.diagCopied}
            </Status>
          )}
          <PrimaryButton onPress={() => void copy()}>{y.diagCopy}</PrimaryButton>
        </div>
        {copied === 'failed' && <ErrorText>{y.diagCopyFailed}</ErrorText>}
      </Panel>
    </>
  );
}
