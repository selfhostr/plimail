import { Button } from '@plimail/ui';
import type { FormEvent } from 'react';
import { FailureNotice } from '../status/FailureNotice.tsx';
import { useOnline } from '../status/useOnline.ts';
import { t } from '../strings.ts';
import { appPasswordLinks, appPasswordProvider, type FailureView } from './errors.ts';
import s from './Onboarding.module.css';

export type Draft = {
  email: string;
  password: string;
  username: string;
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
  smtpTls: 'SSL' | 'STARTTLS';
  skipTls: boolean;
  oauth: 'google' | 'microsoft' | null;
  /** The lookup found nothing: the server fields are for the user to fill. */
  manual: boolean;
  source: string | null;
};

export const emptyDraft: Draft = {
  email: '',
  password: '',
  username: '',
  imapHost: '',
  imapPort: '993',
  smtpHost: '',
  smtpPort: '587',
  smtpTls: 'STARTTLS',
  skipTls: false,
  oauth: null,
  manual: false,
  source: null,
};

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className={s.row}>
      <span className={s.lbl}>
        {label}
        {hint && <span className={s.hint}>{hint}</span>}
      </span>
      {children}
    </div>
  );
}

/** The password and, folded away unless something is wrong with them, the server settings. */
export function ServerStep({
  draft,
  onChange,
  failure,
  busy,
  onSubmit,
  onBack,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  failure: FailureView | null;
  busy: boolean;
  onSubmit: () => void;
  onBack: () => void;
}) {
  const online = useOnline();
  const provider = appPasswordProvider(draft.email);
  const serverWrong = failure?.action === 'server' || failure?.kind === 'invalid_server';
  const passwordWrong = failure?.action === 'password';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  const oauthLabel = draft.oauth === 'google' ? t.onboarding.oauthGoogle : t.onboarding.oauthMicrosoft;
  return (
    <form className={s.form} onSubmit={submit} aria-label={t.onboarding.steps[1]}>
      {draft.manual ? (
        <p className={s.notice}>{t.onboarding.lookupFailed}</p>
      ) : draft.source ? (
        <p className={s.notice}>{t.onboarding.foundVia(draft.source)}</p>
      ) : null}
      {failure && (
        <div className={s.stack}>
          <FailureNotice view={failure}>
            {failure.action === 'trust' && (
              <Button
                onPress={() => {
                  onChange({ skipTls: true });
                  onSubmit();
                }}
              >
                {t.onboarding.trust}
              </Button>
            )}
          </FailureNotice>
          {failure.action === 'trust' && <p className={s.warn}>{t.onboarding.trustWarn}</p>}
          {failure.kind === 'app_password' && provider && (
            <a className={s.link} href={appPasswordLinks[provider]} target="_blank" rel="noreferrer noopener">
              {t.onboarding.appPasswordLink}
            </a>
          )}
        </div>
      )}
      {draft.oauth && (
        <Field label={oauthLabel} hint={t.onboarding.oauthUnavailable}>
          <Button isDisabled>{oauthLabel}</Button>
        </Field>
      )}
      <Field
        label={t.onboarding.password}
        hint={provider ? t.appPasswordHint[provider] : t.onboarding.passwordHint}
      >
        <input
          className={s.input}
          type="password"
          autoComplete="off"
          required
          aria-label={t.onboarding.password}
          aria-invalid={passwordWrong || undefined}
          value={draft.password}
          onChange={(e) => onChange({ password: e.target.value })}
        />
      </Field>
      <details className={s.details} open={draft.manual || serverWrong || undefined}>
        <summary>{t.onboarding.server}</summary>
        <Field label={t.onboarding.username}>
          <input
            className={s.input}
            aria-label={t.onboarding.username}
            value={draft.username}
            onChange={(e) => onChange({ username: e.target.value })}
          />
        </Field>
        <Field label={t.onboarding.imapHost}>
          <input
            className={s.input}
            aria-label={t.onboarding.imapHost}
            aria-invalid={serverWrong || undefined}
            required
            value={draft.imapHost}
            onChange={(e) => onChange({ imapHost: e.target.value })}
          />
        </Field>
        <Field label={t.onboarding.imapPort}>
          <input
            className={s.input}
            inputMode="numeric"
            aria-label={t.onboarding.imapPort}
            required
            value={draft.imapPort}
            onChange={(e) => onChange({ imapPort: e.target.value })}
          />
        </Field>
        <Field label={t.onboarding.smtpHost}>
          <input
            className={s.input}
            aria-label={t.onboarding.smtpHost}
            value={draft.smtpHost}
            onChange={(e) => onChange({ smtpHost: e.target.value })}
          />
        </Field>
        <Field label={t.onboarding.smtpPort}>
          <input
            className={s.input}
            inputMode="numeric"
            aria-label={t.onboarding.smtpPort}
            value={draft.smtpPort}
            onChange={(e) => onChange({ smtpPort: e.target.value })}
          />
        </Field>
        <Field label={t.onboarding.smtpSecurity}>
          <select
            className={s.input}
            aria-label={t.onboarding.smtpSecurity}
            value={draft.smtpTls}
            onChange={(e) => onChange({ smtpTls: e.target.value === 'SSL' ? 'SSL' : 'STARTTLS' })}
          >
            <option value="STARTTLS">STARTTLS</option>
            <option value="SSL">SSL</option>
          </select>
        </Field>
      </details>
      <div className={s.actions}>
        <Button onPress={onBack} isDisabled={busy}>
          {t.onboarding.back}
        </Button>
        <Button variant="primary" type="submit" isDisabled={busy || !online}>
          {busy ? t.onboarding.connecting : t.onboarding.connect}
        </Button>
      </div>
      {!online && <p className={s.error}>{t.offline.banner}</p>}
    </form>
  );
}
