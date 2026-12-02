// The add-account flow: address, automatic lookup, password, connection test, folders, first sync. It is the
// first-run page today and the "Ajouter un compte" of the settings tomorrow: it only asks `onDone`.
import { ApiError, NetworkError, route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api } from '../app/api.ts';
import { useOnline } from '../status/useOnline.ts';
import { t } from '../strings.ts';
import { describeFailure, type FailureView } from './errors.ts';
import { FoldersStep } from './FoldersStep.tsx';
import s from './Onboarding.module.css';
import { type Draft, emptyDraft, ServerStep } from './ServerStep.tsx';
import { SyncStep } from './SyncStep.tsx';

type Step = 'address' | 'server' | 'folders' | 'sync';
const order: readonly Step[] = ['address', 'server', 'folders', 'sync'];

/** The connection test failed: what the server said. The account created for it is already removed. */
class ConnectFailed extends Error {
  readonly code: string;
  constructor(code: string, raw: string) {
    super(raw);
    this.code = code;
  }
}

const sourceLabel: Record<string, string> = {
  ispdb: 'base Thunderbird',
  autoconfig: 'autoconfig du domaine',
  wellknown: 'autoconfig du domaine',
  srv: 'enregistrements DNS',
  mx: 'fournisseur du domaine',
  'mx-ispdb': 'fournisseur du domaine',
  guess: 'déduits du domaine, à vérifier',
};

export function AddAccountFlow({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [step, setStep] = useState<Step>('address');
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [failure, setFailure] = useState<FailureView | null>(null);
  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));

  const lookup = useMutation({
    mutationFn: () => api.call(route('accounts.autodiscover'), { body: { email: draft.email.trim() } }),
    onSuccess: (r) => {
      setLookupError(null);
      patch({
        username: r.username,
        imapHost: r.imap.host,
        imapPort: String(r.imap.port),
        smtpHost: r.smtp?.host ?? '',
        smtpPort: String(r.smtp?.port ?? 587),
        smtpTls: r.smtp?.tls ?? 'STARTTLS',
        oauth: r.oauth,
        manual: false,
        source: sourceLabel[r.source] ?? r.source,
      });
      setStep('server');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 400) return setLookupError(t.onboarding.invalidAddress);
      if (err instanceof ApiError && err.status === 429) return setLookupError(t.onboarding.tooMany);
      if (err instanceof NetworkError) return setLookupError(t.failures.offline.hint);
      // 502 and anything else: the lookup is a convenience, the user can type the settings.
      patch({ username: draft.email.trim(), manual: true, source: null });
      setLookupError(null);
      setStep('server');
    },
  });

  const connect = useMutation({
    mutationFn: async () => {
      const created = await api.call(route('accounts.create'), {
        body: {
          name: draft.email.trim(),
          email_address: draft.email.trim(),
          auth_user: draft.username || draft.email.trim(),
          auth_pass: draft.password,
          imap_host: draft.imapHost.trim(),
          imap_port: draft.imapPort.trim(),
          imap_skip_tls_verify: draft.skipTls,
          ...(draft.smtpHost.trim()
            ? { smtp_host: draft.smtpHost.trim(), smtp_port: draft.smtpPort.trim(), smtp_tls: draft.smtpTls }
            : {}),
        },
      });
      const report = await api.call(route('accounts.reconnect'), {
        params: { id: created.id },
        query: { wait: '1' },
      });
      if ('connection' in report && report.connection === 'failed') {
        // Do not leave a dead account behind: the form is kept, the user fixes it and tries again.
        await api.call(route('accounts.delete'), { params: { id: created.id } }).catch(() => undefined);
        throw new ConnectFailed(report.code, report.error);
      }
      return created.id;
    },
    onMutate: () => setFailure(null),
    onSuccess: (id) => {
      setAccountId(id);
      void queryClient.invalidateQueries({ queryKey: ['accounts.list'] });
      setStep('folders');
    },
    onError: (err) => {
      const email = draft.email.trim();
      if (err instanceof ConnectFailed)
        setFailure(describeFailure({ code: err.code, raw: err.message, email }));
      else if (err instanceof NetworkError) setFailure(describeFailure({ offline: true, email }));
      else if (err instanceof ApiError && err.status === 400)
        setFailure(describeFailure({ invalidServer: true, raw: err.message, email }));
      else setFailure(describeFailure({ raw: err instanceof Error ? err.message : '', email }));
    },
  });

  const submitAddress = (e: FormEvent) => {
    e.preventDefault();
    lookup.mutate();
  };

  /** Back from the sync step after an error: the account does not work, so it goes and the form returns. */
  const restart = () => {
    if (accountId)
      void api.call(route('accounts.delete'), { params: { id: accountId } }).catch(() => undefined);
    setAccountId(null);
    void queryClient.invalidateQueries({ queryKey: ['accounts.list'] });
    setStep('server');
  };

  const index = order.indexOf(step);
  return (
    <div className={s.page}>
      <aside className={s.rail}>
        <span className={s.brand}>Plimail</span>
        <ol className={s.steps} aria-label={t.onboarding.stepsLabel}>
          {order.map((id, i) => (
            <li
              key={id}
              className={s.step}
              aria-current={i === index ? 'step' : undefined}
              data-done={i < index ? '' : undefined}
            >
              <span className={s.num} aria-hidden="true">
                {i + 1}
              </span>
              {t.onboarding.steps[i]}
            </li>
          ))}
        </ol>
      </aside>
      <main id="main" className={s.scroll} tabIndex={-1}>
        <h1 className={s.title}>{step === 'sync' ? t.onboarding.syncTitle : t.onboarding.title}</h1>
        <p className={s.sub}>
          {step === 'address' ? t.onboarding.sub : step === 'folders' ? t.onboarding.folders : draft.email}
        </p>
        {step === 'address' && (
          <form className={s.form} onSubmit={submitAddress} aria-label={t.onboarding.steps[0]}>
            <div className={s.row}>
              <span className={s.lbl}>
                {t.onboarding.address}
                <span className={s.hint}>{t.onboarding.addressHint}</span>
              </span>
              <input
                className={s.input}
                type="email"
                autoComplete="email"
                required
                aria-label={t.onboarding.address}
                aria-invalid={lookupError ? true : undefined}
                placeholder={t.onboarding.addressPlaceholder}
                value={draft.email}
                onChange={(e) => patch({ email: e.target.value })}
              />
            </div>
            {lookupError && (
              <p role="alert" className={s.error}>
                {lookupError}
              </p>
            )}
            {!online && <p className={s.error}>{t.offline.banner}</p>}
            <div className={s.actions}>
              <Button variant="primary" type="submit" isDisabled={lookup.isPending || !online}>
                {lookup.isPending ? t.onboarding.searching : t.onboarding.next}
              </Button>
            </div>
          </form>
        )}
        {step === 'server' && (
          <ServerStep
            draft={draft}
            onChange={patch}
            failure={failure}
            busy={connect.isPending}
            onSubmit={() => connect.mutate()}
            onBack={() => {
              setFailure(null);
              setStep('address');
            }}
          />
        )}
        {step === 'folders' && accountId && (
          <FoldersStep
            accountId={accountId}
            onDone={(r) => {
              setUnsupported(r.unsupported);
              setStep('sync');
            }}
          />
        )}
        {step === 'sync' && accountId && (
          <SyncStep
            accountId={accountId}
            unsupportedFolders={unsupported}
            onOpen={onDone}
            onRestart={restart}
          />
        )}
      </main>
    </div>
  );
}
