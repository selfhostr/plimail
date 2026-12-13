// Add and edit a mail account in Réglages. The logic is `useAccountForm`, shared with the first-run page.
import { route } from '@plimail/client';
import { useEffect, useState } from 'react';
import { ColorPicker } from '../../accounts/ColorPicker.tsx';
import { ProviderHelp } from '../../onboarding/ProviderHelp.tsx';
import { Segmented, Select } from '../Controls.tsx';
import { Check, Field, FormDialog, kit, Status, TextButton } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { AliasList } from './aliases.tsx';
import { DavOfferFields, useDavOffer } from './DavOffer.tsx';
import { codeText } from './errors.ts';
import { OAuthButtons, oauthStartHref } from './oauth.tsx';
import { a } from './strings.ts';
import {
  type Account,
  type Draft,
  type Probe,
  type Test,
  useAccountForm,
  validPort,
} from './useAccountForm.ts';

const securityOptions = [
  { value: 'SSL' as const, label: a.form.ssl },
  { value: 'STARTTLS' as const, label: a.form.starttls },
];

const protocolOptions = [
  { value: 'imap' as const, label: 'IMAP' },
  { value: 'jmap' as const, label: 'JMAP' },
];
const jmapAuthOptions = [
  { value: 'password' as const, label: a.form.jmapPassword },
  { value: 'token' as const, label: a.form.jmapToken },
];

export function AccountDialog({ account, onClose }: { account: Account | null; onClose: () => void }) {
  // A new account with a password: its calendar and contacts are offered next, in a dialog of their own.
  const [created, setCreated] = useState<string | null>(null);
  if (created) return <DavOfferDialog accountId={created} onClose={onClose} />;
  return <MailAccountDialog account={account} onClose={onClose} onCreated={setCreated} />;
}

function DavOfferDialog({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const offer = useDavOffer(accountId);
  const refused = offer.found?.authFailed ?? false;
  // Nothing found: nothing to ask. A refused password is said, so the person knows why.
  useEffect(() => {
    if (offer.nothing && !refused) onClose();
  }, [offer.nothing, refused, onClose]);
  const submit = () => {
    // Every ticked server created (a retry after a wrong password skips those already made).
    if (!offer.ticked) return onClose();
    offer.enable.mutate(undefined, {
      onSuccess: (failed) => {
        if (failed.length === 0) onClose();
      },
    });
  };
  return (
    <FormDialog
      open
      title={a.davOffer.title}
      submitLabel={offer.ticked ? a.davOffer.enableFinish : a.davOffer.finish}
      pending={offer.enable.isPending}
      canSubmit={!offer.discovery.isPending && (!offer.ticked || offer.ready)}
      onSubmit={submit}
      onClose={onClose}
    >
      <DavOfferFields offer={offer} />
    </FormDialog>
  );
}

function MailAccountDialog({
  account,
  onClose,
  onCreated,
}: {
  account: Account | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const f = useAccountForm(account, (saved) => {
    if (account === null && !saved.oauth_provider && saved.protocol !== 'jmap') onCreated(saved.id);
    else onClose();
  });
  const {
    adding,
    jmap,
    oauth,
    draft,
    set,
    test,
    showServer,
    setShowServer,
    discovered,
    detect,
    detectError,
  } = f;
  const { error, passwordError, setPasswordError, save, base, testRunning, failedTest, submit, runTest } = f;
  const { integrations } = f;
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
          {adding && (
            <Segmented
              legend={a.form.protocol}
              value={draft.protocol}
              options={protocolOptions}
              onChange={(v) => set('protocol', v)}
            />
          )}
          {adding && !jmap ? (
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
          ) : adding ? (
            <Field
              label={a.form.email}
              type="email"
              value={draft.email}
              onChange={(v) => set('email', v)}
              autoComplete="off"
              autoFocus
            />
          ) : (
            <Field label={a.form.email} value={draft.email} onChange={() => {}} isDisabled />
          )}
          {adding && jmap && (
            <Field
              label={a.form.jmapUrl}
              type="url"
              value={draft.jmapUrl}
              onChange={(v) => set('jmapUrl', v)}
              hint={a.form.jmapUrlHint}
              autoComplete="off"
            />
          )}
          {discovered && !jmap && (
            <p role="status" className={s.hintBox}>
              {a.form.detected(a.form.sources[discovered.source] ?? discovered.source, discovered.domain)}
            </p>
          )}
          {adding && !jmap && <ProviderHelp email={draft.email} />}
          {adding && !jmap && !oauthKind && <OAuthButtons from="settings" />}
          {oauthKind && !jmap && (
            <OauthChoice
              kind={oauthKind}
              name={oauthName}
              loading={integrations.isPending}
              configured={configured}
              from="settings"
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
          {adding && jmap && (
            <Segmented
              legend={a.form.jmapAuth}
              value={draft.useToken ? 'token' : 'password'}
              options={jmapAuthOptions}
              onChange={(v) => set('useToken', v === 'token')}
            />
          )}
          {jmap && adding && !draft.useToken && (
            <Field
              label={a.form.user}
              value={draft.user}
              onChange={(v) => set('user', v)}
              autoComplete="off"
              placeholder={draft.email}
            />
          )}
          {jmap && draft.useToken && (
            <Field
              label={a.form.jmapToken}
              type="password"
              value={draft.jmapToken}
              onChange={(v) => set('jmapToken', v)}
              hint={a.form.jmapTokenHint}
              autoComplete="off"
            />
          )}
          {!oauth && !(jmap && draft.useToken) && (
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
          <div className={s.fieldGroup}>
            <span className={s.fieldLabel}>{a.form.color}</span>
            <ColorPicker value={draft.color} onChange={(c) => set('color', c)} />
          </div>
          {!adding && (
            <Check label={a.form.unified} checked={draft.unified} onChange={(v) => set('unified', v)} />
          )}
          {!jmap && (
            <TextButton
              className={s.start}
              onPress={() => setShowServer((v) => !v)}
              aria-expanded={showServer}
            >
              {showServer ? a.form.serverHide : a.form.serverShow}
            </TextButton>
          )}
          {!jmap && showServer && <ServerFields draft={draft} set={set} locked={oauth !== null} />}
          {!adding && account && <AliasList accountId={account.id} />}
        </>
      </FormDialog>
    </>
  );
}

function probeLine(label: string, probe: Probe, okText?: string) {
  return (
    <li key={label} className={s.probe}>
      <Status tone={probe.ok ? 'ok' : 'bad'}>
        {probe.ok
          ? okText
            ? `${label} : ${okText}`
            : a.test.ok(label)
          : a.test.failed(label, probe.code, codeText(probe.code))}
      </Status>
      {!probe.ok && probe.error && <p className={s.hintBox}>{probe.error}</p>}
    </li>
  );
}

function TestResult({ test }: { test: Test }) {
  if (test.state === 'jmap') {
    return (
      <ul className={s.probes} aria-label={a.test.title}>
        {probeLine(a.test.jmap, test.probe, a.test.jmapOk)}
        {test.sessionUrl && <li className={s.hintBox}>{a.test.jmapSession(test.sessionUrl)}</li>}
      </ul>
    );
  }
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
  from,
}: {
  kind: 'google' | 'microsoft';
  name: string;
  loading: boolean;
  configured: boolean;
  from: 'settings' | 'app';
}) {
  return (
    <div className={s.fieldGroup}>
      <span className={s.fieldLabel}>{a.form.oauthTitle}</span>
      {/* Not offered by this server: no button, only the way around it. */}
      {configured && (
        <a className={`${kit.textBtn} ${s.linkBtn}`} href={oauthStartHref(kind, { from })}>
          {a.form.oauthButton(name)}
        </a>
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
