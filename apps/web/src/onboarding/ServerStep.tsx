import { Button } from '@plimail/ui';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { Draft, Test } from '../settings/accounts/useAccountForm.ts';
import { InfoTip } from '../settings/kit/InfoTip.tsx';
import { FailureNotice } from '../status/FailureNotice.tsx';
import { useOnline } from '../status/useOnline.ts';
import { t } from '../strings.ts';
import { describeFailure, type FailureView } from './errors.ts';
import s from './Onboarding.module.css';
import { ProviderHelp } from './ProviderHelp.tsx';
import { helpProviderOf, portHint, takesAppPassword } from './providerHelp.ts';

/** What the connection test said, as a failure the person can act on; null while it has not failed. */
export function failureOf(test: Test | null, email: string): FailureView | null {
  if (!test || test.state === 'running') return null;
  if (test.state === 'done') {
    const bad = !test.imap.ok ? test.imap : test.smtp && !test.smtp.ok ? test.smtp : null;
    return bad && !bad.ok ? describeFailure({ code: bad.code, raw: bad.error ?? '', email }) : null;
  }
  if (test.state === 'jmap') return null;
  if (test.state === 'invalid') return describeFailure({ invalidServer: true, raw: test.message, email });
  if (test.state === 'tooMany')
    return { ...describeFailure({ email }), title: t.onboarding.tooMany, hint: '' };
  return describeFailure({ offline: true, email });
}

function Field({
  label,
  hint,
  info,
  children,
}: {
  label: string;
  hint?: string | undefined;
  info?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className={s.row}>
      <span className={s.lbl}>
        {info ? (
          <span className={s.labelLine}>
            {label}
            <InfoTip>{info}</InfoTip>
          </span>
        ) : (
          label
        )}
        {hint && <span className={s.hint}>{hint}</span>}
      </span>
      {children}
    </div>
  );
}

function Text({
  label,
  value,
  onChange,
  invalid,
  required,
  numeric,
  type,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  invalid?: boolean | undefined;
  required?: boolean;
  numeric?: boolean;
  type?: string;
}) {
  return (
    <Field label={label}>
      <input
        className={s.input}
        type={type}
        inputMode={numeric ? 'numeric' : undefined}
        required={required}
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** The password and, folded away unless something is wrong with them, the server settings. */
export function ServerStep({
  draft,
  set,
  email,
  test,
  busy,
  manual,
  lookupFailed,
  source,
  host,
  onSubmit,
  onBack,
}: {
  draft: Draft;
  set: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  email: string;
  test: Test | null;
  busy: boolean;
  /** The servers are typed: they show at once. */
  manual: boolean;
  lookupFailed: boolean;
  source: string | null;
  /** Who hosts the mailbox, as the lookup says. */
  host: string | null;
  onSubmit: () => void;
  onBack: () => void;
}) {
  const online = useOnline();
  // Accepting the certificate retests once the form holds the choice, not with the previous render's.
  const [trusting, setTrusting] = useState(false);
  useEffect(() => {
    if (trusting && draft.skipVerify) {
      setTrusting(false);
      onSubmit();
    }
  }, [trusting, draft.skipVerify, onSubmit]);
  const known = helpProviderOf(email, host);
  const password = known && takesAppPassword(known) ? t.onboarding.appPassword : t.onboarding.password;
  const failure = failureOf(test, email);
  const serverWrong = failure?.action === 'server' || failure?.kind === 'invalid_server';
  const passwordWrong = failure?.action === 'password';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <form className={s.form} onSubmit={submit} aria-label={t.onboarding.steps[1]}>
      {lookupFailed ? (
        <p className={s.notice}>{t.onboarding.lookupFailed}</p>
      ) : source && !known ? (
        <p className={s.notice}>{t.onboarding.foundVia(source)}</p>
      ) : null}
      {busy && (
        <p role="status" className={s.notice}>
          {t.onboarding.testing}
        </p>
      )}
      {failure && (
        <div className={s.stack}>
          <FailureNotice view={failure}>
            {failure.action === 'trust' && (
              <Button
                onPress={() => {
                  set('skipVerify', true);
                  setTrusting(true);
                }}
              >
                {t.onboarding.trust}
              </Button>
            )}
          </FailureNotice>
          {failure.action === 'trust' && <p className={s.warn}>{t.onboarding.trustWarn}</p>}
        </div>
      )}
      {known && <ProviderHelp provider={known} />}
      <Field label={password} info={known ? undefined : t.onboarding.passwordHint}>
        <input
          className={s.input}
          type="password"
          autoComplete="off"
          required
          aria-label={password}
          aria-invalid={passwordWrong || undefined}
          value={draft.password}
          onChange={(e) => set('password', e.target.value)}
        />
      </Field>
      <details className={s.details} open={manual || serverWrong || undefined}>
        <summary>{t.onboarding.server}</summary>
        <p className={s.notice}>{t.onboarding.serverExplain}</p>
        <Text label={t.onboarding.username} value={draft.user} onChange={(v) => set('user', v)} />
        <Text
          label={t.onboarding.imapHost}
          required
          invalid={serverWrong}
          value={draft.imapHost}
          onChange={(v) => set('imapHost', v)}
        />
        <Text
          label={t.onboarding.imapPort}
          numeric
          required
          value={draft.imapPort}
          onChange={(v) => set('imapPort', v)}
        />
        <Field
          label={t.onboarding.imapSecurity}
          hint={portHint('imap', draft.imapPort, draft.imapSecurity) ?? undefined}
        >
          <select
            className={s.input}
            aria-label={t.onboarding.imapSecurity}
            value={draft.imapSecurity}
            onChange={(e) => set('imapSecurity', e.target.value === 'STARTTLS' ? 'STARTTLS' : 'SSL')}
          >
            <option value="SSL">SSL</option>
            <option value="STARTTLS">STARTTLS</option>
          </select>
        </Field>
        <Text label={t.onboarding.smtpHost} value={draft.smtpHost} onChange={(v) => set('smtpHost', v)} />
        <Text
          label={t.onboarding.smtpPort}
          numeric
          value={draft.smtpPort}
          onChange={(v) => set('smtpPort', v)}
        />
        <Field
          label={t.onboarding.smtpSecurity}
          hint={portHint('smtp', draft.smtpPort, draft.smtpSecurity) ?? undefined}
        >
          <select
            className={s.input}
            aria-label={t.onboarding.smtpSecurity}
            value={draft.smtpSecurity}
            onChange={(e) => set('smtpSecurity', e.target.value === 'SSL' ? 'SSL' : 'STARTTLS')}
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
