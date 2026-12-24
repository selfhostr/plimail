// The page shown for an unexpected error: what happened in plain words, two ways out, and the technical
// details folded away. Nothing leaves the browser unless the user presses "Copier le rapport".
import { Button, EmptyState } from '@plimail/ui';
import { useState } from 'react';
import { Link } from 'react-aria-components';
import { collectInfo, type ErrorInfo, reportText } from './errorInfo.ts';
import { IconAlert } from './icons.tsx';
import s from './Pages.module.css';
import { p } from './strings.ts';

export function ErrorView({ error }: { error: unknown }) {
  const [info] = useState<ErrorInfo>(() => collectInfo(error));
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle');
  const report = reportText(info);
  return (
    <div className={s.fail} role="alert">
      <EmptyState level={1} icon={<IconAlert />} title={p.error.title} description={p.error.description} />
      <div className={s.actions}>
        <Button variant="primary" onPress={() => window.location.reload()}>
          {p.reload}
        </Button>
        <Link href="/mail" className={s.linkButton}>
          {p.backToMail}
        </Link>
      </div>
      <details className={s.details}>
        <summary className={s.summary}>{p.error.details}</summary>
        <div className={s.detailBody}>
          <p className={s.note}>
            {p.error.id} : <code>{info.id}</code>
          </p>
          <pre className={s.report}>{report}</pre>
          <p className={s.note}>{p.error.noPrivate}</p>
          <div className={s.inline}>
            <Button
              onPress={async () => {
                try {
                  // Absent on http.
                  await navigator.clipboard.writeText(report);
                  setCopy('done');
                } catch {
                  setCopy('failed');
                }
              }}
            >
              {p.error.copy}
            </Button>
            <span role="status" className={s.note}>
              {copy === 'done' ? p.error.copied : copy === 'failed' ? p.error.copyFailed : ''}
            </span>
          </div>
        </div>
      </details>
    </div>
  );
}
