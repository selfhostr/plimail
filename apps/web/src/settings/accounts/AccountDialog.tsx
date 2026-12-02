// Add and edit a mail account. Adding is detect (autodiscover) -> test -> create. `accounts.test` tries the
// servers with what the form holds and saves nothing, so a wrong password is found before the account
// exists. A failed test shows what failed; the person fixes it, tests again, or adds the account anyway.
import { ApiError, type CallResult, type RouteById, route } from '@plimail/client';
import type { ConnectionProbe } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { api } from '../../app/api.ts';
import { Select } from '../Controls.tsx';
import { Check, Field, FormDialog, kit, Status, TextButton } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { AliasList } from './aliases.tsx';
import { codeOf, codeText, statusOf } from './errors.ts';
import { a } from './strings.ts';

type Account = CallResult<RouteById<'accounts.list'>>[number];
type Discovered = CallResult<RouteById<'accounts.autodiscover'>>;
type Security = 'SSL' | 'STARTTLS';

type Draft = {
  email: string;
  name: string;
  senderName: string;
  password: string;
  imapHost: string;
  imapPort: string;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: Security;
  user: string;
  smtpUser: string;
  skipVerify: boolean;
  color: string;
  unified: boolean;
};

function draftOf(acc: Account | null): Draft {
  return {
    email: acc?.email_address ?? '',
    name: acc?.name ?? '',
    senderName: acc?.sender_name ?? '',
    password: '',
    imapHost: acc?.imap_host ?? '',
    imapPort: String(acc?.imap_port ?? 993),
    imapSecurity: acc?.imap_tls === false ? 'STARTTLS' : 'SSL',
    smtpHost: acc?.smtp_host ?? '',
    smtpPort: String(acc?.smtp_port ?? 465),
    smtpSecurity: acc?.smtp_tls === 'STARTTLS' ? 'STARTTLS' : 'SSL',
    user: acc?.auth_user ?? '',
    smtpUser: acc?.smtp_auth_user ?? '',
    skipVerify: acc?.imap_skip_tls_verify ?? false,
    color: acc?.color ?? '#6366f1',
    unified: acc?.include_in_unified_inbox ?? true,
  };
}

const validPort = (v: string) => /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535;
const sameHost = (x: string, y: string | null) =>
  x.trim().toLowerCase().replace(/\.+$/, '') === (y ?? '').toLowerCase();
const securityOptions = [
  { value: 'SSL' as const, label: a.form.ssl },
  { value: 'STARTTLS' as const, label: a.form.starttls },
];

type Probe = z.infer<typeof ConnectionProbe>;
type Test =
  | { state: 'running' }
  | { state: 'done'; imap: Probe; smtp: Probe | null }
  | { state: 'invalid'; message: string }
  | { state: 'tooMany' }
  | { state: 'unreachable' };

const passed = (t: Test | null) => t?.state === 'done' && t.imap.ok && (t.smtp === null || t.smtp.ok);

export function AccountDialog({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const qc = useQueryClient();
  const adding = account === null;
  const oauth = account?.oauth_provider ?? null;
  const [draft, setDraft] = useState(() => draftOf(account));
  const [test, setTest] = useState<Test | null>(null);
  // A result is about the form as it was tested: any change to the form makes it stale.
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setTest((t) => (t?.state === 'running' ? t : null));
  };
  const [showServer, setShowServer] = useState(!adding);
  const [discovered, setDiscovered] = useState<Discovered | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const current = account;
  const refresh = () => qc.invalidateQueries({ queryKey: ['accounts.list'] });

  const integrations = useQuery({
    queryKey: ['integrations.status'],
    queryFn: ({ signal }) => api.call(route('integrations.status'), {}, { signal }),
    enabled: discovered?.oauth != null,
  });

  const detect = useMutation({
    mutationFn: (email: string) => api.call(route('accounts.autodiscover'), { body: { email } }),
    onSuccess: (r) => {
      setDiscovered(r);
      setDetectError(null);
      setDraft((d) => ({
        ...d,
        name: d.name || r.domain,
        user: r.username,
        imapHost: r.imap.host,
        imapPort: String(r.imap.port),
        imapSecurity: r.imap.tls,
        smtpHost: r.smtp?.host ?? '',
        smtpPort: String(r.smtp?.port ?? 465),
        smtpSecurity: r.smtp?.tls ?? 'SSL',
        smtpUser: r.smtpUsername ?? '',
      }));
    },
    onError: (err) => {
      setDiscovered(null);
      setShowServer(true);
      const status = statusOf(err);
      setDetectError(
        status === 429 ? a.form.detectTooMany : status === 400 ? a.form.detectInvalid : a.form.detectFailed,
      );
    },
  });

  /** Tries the servers with the form's values, saving nothing. Resolves to the result (also kept for display). */
  async function runTest(): Promise<Test> {
    setTest({ state: 'running' });
    const smtpHost = draft.smtpHost.trim();
    let result: Test;
    try {
      const r = await api.call(route('accounts.test'), {
        body: {
          ...(current && { accountId: current.id }),
          email_address: draft.email.trim(),
          imap_host: draft.imapHost.trim(),
          imap_port: Number(draft.imapPort),
          imap_skip_tls_verify: draft.skipVerify,
          smtp_host: smtpHost || null,
          ...(smtpHost && { smtp_port: Number(draft.smtpPort), smtp_tls: draft.smtpSecurity }),
          auth_user: draft.user.trim() || draft.email.trim(),
          ...(draft.password && { auth_pass: draft.password }),
          smtp_auth_user: draft.smtpUser.trim() || null,
        },
      });
      result = { state: 'done', imap: r.imap, smtp: r.smtp };
    } catch (err) {
      const status = statusOf(err);
      result =
        status === 429
          ? { state: 'tooMany' }
          : status === 400 && err instanceof ApiError
            ? { state: 'invalid', message: err.message }
            : { state: 'unreachable' };
    }
    setTest(result);
    return result;
  }

  const save = useMutation({
    mutationFn: async () => {
      const port = Number(draft.imapPort);
      const smtpPort = Number(draft.smtpPort);
      const smtpUser = draft.smtpUser.trim() || null;
      if (current === null) {
        const acc = await api.call(route('accounts.create'), {
          body: {
            name: draft.name.trim(),
            email_address: draft.email.trim(),
            sender_name: draft.senderName.trim() || null,
            imap_host: draft.imapHost.trim(),
            imap_port: port,
            imap_skip_tls_verify: draft.skipVerify,
            ...(draft.smtpHost.trim() && {
              smtp_host: draft.smtpHost.trim(),
              smtp_port: smtpPort,
              smtp_tls: draft.smtpSecurity,
            }),
            auth_user: draft.user.trim() || draft.email.trim(),
            auth_pass: draft.password,
            smtp_auth_user: smtpUser,
          },
        });
        return acc;
      }
      const acc = await api.call(route('accounts.update'), {
        params: { id: current.id },
        body: {
          name: draft.name.trim(),
          sender_name: draft.senderName.trim() || null,
          color: draft.color,
          include_in_unified_inbox: draft.unified,
          auth_user: draft.user.trim() || null,
          ...(!oauth && {
            imap_host: draft.imapHost.trim(),
            imap_port: port,
            imap_skip_tls_verify: draft.skipVerify,
            smtp_host: draft.smtpHost.trim() || null,
            smtp_port: smtpPort,
            smtp_tls: draft.smtpSecurity,
            smtp_auth_user: smtpUser,
            ...(draft.password && { auth_pass: draft.password }),
          }),
        },
      });
      return acc;
    },
    onSuccess: () => {
      setError(null);
      setPasswordError(null);
      void refresh();
      onClose();
    },
    onError: (err) => {
      if (codeOf(err) === 'password_required_for_host') setPasswordError(a.form.passwordRequired);
      else setError(a.form.saveError);
    },
  });

  const portsOk = validPort(draft.imapPort) && (draft.smtpHost.trim() === '' || validPort(draft.smtpPort));
  const base =
    draft.name.trim() !== '' &&
    (adding ? draft.email.trim() !== '' && draft.imapHost.trim() !== '' && draft.password !== '' : true) &&
    (oauth !== null || portsOk);
  const testRunning = test?.state === 'running';
  /** Adding after a failed test: the second press adds the account anyway. */
  const failedTest = adding && test !== null && !testRunning && !passed(test);

  async function submit() {
    if (adding && !failedTest && !passed(test)) {
      if (!(await runTest().then(passed))) return;
    }
    if (
      !adding &&
      !oauth &&
      current &&
      !sameHost(draft.imapHost, current.imap_host) &&
      draft.password === ''
    ) {
      setPasswordError(a.form.passwordRequired);
      return;
    }
    setPasswordError(null);
    save.mutate();
  }

  const oauthKind = discovered?.oauth ?? null;
  const oauthName = oauthKind ? a.mail.oauth(oauthKind) : '';
  const configured = oauthKind && integrations.data ? integrations.data[oauthKind].configured : false;

  const submitLabel = adding ? (failedTest ? a.form.submitAnyway : a.form.submitAdd) : a.dav.save;

  return (
    <>
      <FormDialog
        open
        title={account ? a.form.editTitle(account.name) : a.form.addTitle}
        submitLabel={submitLabel}
        pending={save.isPending || testRunning}
        canSubmit={base}
        error={error}
        onSubmit={() => void submit()}
        onClose={onClose}
        extraAction={
          oauth === null ? (
            <TextButton onPress={() => void runTest()} isDisabled={!base || testRunning || save.isPending}>
              {a.form.test}
            </TextButton>
          ) : undefined
        }
      >
        {test && <TestResult test={test} />}
        <>
          {adding ? (
            <div className={s.inline}>
              <Field
                label={a.form.email}
                type="email"
                value={draft.email}
                onChange={(v) => set('email', v)}
                autoComplete="off"
                autoFocus
                error={detectError}
              />
              <TextButton
                onPress={() => detect.mutate(draft.email.trim())}
                isDisabled={draft.email.trim() === '' || detect.isPending}
              >
                {detect.isPending ? a.form.detecting : a.form.detect}
              </TextButton>
            </div>
          ) : (
            <Field label={a.form.email} value={draft.email} onChange={() => {}} isDisabled />
          )}
          {discovered && (
            <p role="status" className={s.hintBox}>
              {a.form.detected(a.form.sources[discovered.source] ?? discovered.source, discovered.domain)}
            </p>
          )}
          {oauthKind && (
            <OauthChoice
              kind={oauthKind}
              name={oauthName}
              loading={integrations.isPending}
              configured={configured}
            />
          )}
          <div className={s.half}>
            <Field
              label={a.form.name}
              value={draft.name}
              onChange={(v) => set('name', v)}
              autoComplete="off"
            />
            <Field
              label={a.form.senderName}
              value={draft.senderName}
              onChange={(v) => set('senderName', v)}
              hint={a.form.senderHint}
            />
          </div>
          {!oauth && (
            <Field
              label={a.form.password}
              type="password"
              value={draft.password}
              onChange={(v) => {
                set('password', v);
                setPasswordError(null);
              }}
              autoComplete="new-password"
              hint={adding ? undefined : a.form.passwordKeep}
              error={passwordError}
            />
          )}
          {!adding && (
            <>
              <div className={s.fieldGroup}>
                <label className={s.fieldLabel} htmlFor="account-color">
                  {a.form.color}
                </label>
                <input
                  id="account-color"
                  type="color"
                  className={s.colorInput}
                  value={draft.color}
                  onChange={(e) => set('color', e.target.value)}
                />
              </div>
              <Check label={a.form.unified} checked={draft.unified} onChange={(v) => set('unified', v)} />
            </>
          )}
          <TextButton className={s.start} onPress={() => setShowServer((v) => !v)} aria-expanded={showServer}>
            {showServer ? a.form.serverHide : a.form.serverShow}
          </TextButton>
          {showServer && <ServerFields draft={draft} set={set} locked={oauth !== null} />}
          {!adding && account && <AliasList accountId={account.id} />}
        </>
      </FormDialog>
    </>
  );
}

function probeLine(label: string, probe: Probe) {
  return (
    <li key={label} className={s.probe}>
      <Status tone={probe.ok ? 'ok' : 'bad'}>
        {probe.ok ? a.test.ok(label) : a.test.failed(label, probe.code, codeText(probe.code))}
      </Status>
      {!probe.ok && probe.error && <p className={s.hintBox}>{probe.error}</p>}
    </li>
  );
}

function TestResult({ test }: { test: Test }) {
  if (test.state === 'done') {
    return (
      <ul className={s.probes} aria-label={a.test.title}>
        {probeLine(a.test.imap, test.imap)}
        {test.smtp ? probeLine(a.test.smtp, test.smtp) : null}
      </ul>
    );
  }
  const text =
    test.state === 'running'
      ? a.test.running
      : test.state === 'invalid'
        ? a.test.invalid(test.message)
        : test.state === 'tooMany'
          ? a.test.tooMany
          : a.test.unreachable;
  return (
    <div role="status" className={s.fieldGroup} aria-label={a.test.title}>
      <Status tone={test.state === 'running' ? 'busy' : 'bad'}>{text}</Status>
    </div>
  );
}

export function OauthChoice({
  kind,
  name,
  loading,
  configured,
}: {
  kind: 'google' | 'microsoft';
  name: string;
  loading: boolean;
  configured: boolean;
}) {
  const path = route(kind === 'google' ? 'oauth.googleStart' : 'oauth.microsoftStart').path;
  return (
    <div className={s.fieldGroup}>
      <span className={s.fieldLabel}>{a.form.oauthTitle}</span>
      {configured ? (
        <a className={`${kit.textBtn} ${s.linkBtn}`} href={path}>
          {a.form.oauthButton(name)}
        </a>
      ) : (
        <TextButton isDisabled>{a.form.oauthButton(name)}</TextButton>
      )}
      <p className={s.hintBox}>
        {loading ? a.form.oauthLoading : configured ? a.form.oauthHint(name) : a.form.oauthOff(name)}
      </p>
    </div>
  );
}

function ServerFields({
  draft,
  set,
  locked,
}: {
  draft: Draft;
  set: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  locked: boolean;
}) {
  const security = (
    key: 'imapSecurity' | 'smtpSecurity',
    portKey: 'imapPort' | 'smtpPort',
    label: string,
  ) => (
    <div className={s.fieldGroup}>
      <span className={s.fieldLabel}>{label}</span>
      <Select
        aria-label={label}
        value={draft[key]}
        options={securityOptions}
        onChange={(v) => {
          set(key, v);
          const defaults =
            key === 'imapSecurity' ? { SSL: '993', STARTTLS: '143' } : { SSL: '465', STARTTLS: '587' };
          const other = v === 'SSL' ? defaults.STARTTLS : defaults.SSL;
          if (draft[portKey] === other) set(portKey, defaults[v]);
        }}
      />
    </div>
  );
  return (
    <>
      <div className={kit.pair}>
        <Field
          label={a.form.imapHost}
          value={draft.imapHost}
          onChange={(v) => set('imapHost', v)}
          isDisabled={locked}
        />
        <Field
          label={a.form.imapPort}
          value={draft.imapPort}
          onChange={(v) => set('imapPort', v)}
          inputMode="numeric"
          isDisabled={locked}
          error={validPort(draft.imapPort) ? null : a.form.portInvalid}
        />
      </div>
      {security('imapSecurity', 'imapPort', a.form.imapSecurity)}
      <div className={kit.pair}>
        <Field
          label={a.form.smtpHost}
          value={draft.smtpHost}
          onChange={(v) => set('smtpHost', v)}
          isDisabled={locked}
        />
        <Field
          label={a.form.smtpPort}
          value={draft.smtpPort}
          onChange={(v) => set('smtpPort', v)}
          inputMode="numeric"
          isDisabled={locked}
          error={draft.smtpHost.trim() === '' || validPort(draft.smtpPort) ? null : a.form.portInvalid}
        />
      </div>
      {security('smtpSecurity', 'smtpPort', a.form.smtpSecurity)}
      <div className={kit.pair}>
        <Field label={a.form.user} value={draft.user} onChange={(v) => set('user', v)} autoComplete="off" />
        <Field
          label={a.form.smtpUser}
          value={draft.smtpUser}
          onChange={(v) => set('smtpUser', v)}
          hint={a.form.smtpUserHint}
          isDisabled={locked}
        />
      </div>
      {!locked && (
        <Check label={a.form.skipVerify} checked={draft.skipVerify} onChange={(v) => set('skipVerify', v)} />
      )}
    </>
  );
}
