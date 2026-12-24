// Add and edit a mail account in Réglages. The logic is `useAccountForm`, shared with the first-run page.
import { useEffect, useState } from 'react';
import { ColorPicker } from '../../accounts/ColorPicker.tsx';
import { plainMessage } from '../../app/plain/plain.ts';
import { ProviderHelp } from '../../onboarding/ProviderHelp.tsx';
import { helpProviderOf, takesAppPassword } from '../../onboarding/providerHelp.ts';
import { Segmented, Select } from '../Controls.tsx';
import { Check, Field, FormDialog, kit, Panel, Status, TextButton } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { AliasList } from './aliases.tsx';
import { DavOfferFields, useDavOffer } from './DavOffer.tsx';
import { codeText, encryptionText } from './errors.ts';
import { googleStep } from './GoogleStep.tsx';
import { jmapAddressNeeded } from './jmapAddress.ts';
import { MicrosoftBlockedDialog, MicrosoftNewDialog } from './MicrosoftSignIn.tsx';
import { ProviderChoice } from './ProviderChoice.tsx';
import { BackButton, StepDialog } from './StepDialog.tsx';
import { type MailAccount, useAccountsScope } from './scope.ts';
import { a } from './strings.ts';
import { type Draft, type Probe, type Test, useAccountForm, validPort } from './useAccountForm.ts';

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

export function AccountDialog({ account, onClose }: { account: MailAccount | null; onClose: () => void }) {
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
  account: MailAccount | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { own, words } = useAccountsScope();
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
    step,
    redirecting,
  } = f;
  const { error, passwordError, setPasswordError, save, base, testRunning, failedTest, submit, runTest } = f;
  const { jmapAddress } = f;
  // Adding an IMAP account starts with the address alone: the rest of the form follows the lookup.
  const addressStep = adding && step === 'address';
  const submitLabel = addressStep
    ? a.form.next
    : adding
      ? failedTest
        ? a.form.submitAnyway
        : a.form.submitAdd
      : a.dav.save;
  const email = draft.email.trim();
  // Asked right under the address, and right under the steps that say where to get it.
  const known = adding && !jmap && !addressStep ? helpProviderOf(email) : null;

  if (step === 'provider')
    return (
      <Panel open title={a.form.addTitle} onClose={onClose}>
        <ProviderChoice onChoose={(p) => void f.choose(p)} />
      </Panel>
    );
  if (step === 'google')
    return <StepDialog title={a.form.addGoogle} view={googleStep(f)} onBack={f.back} onClose={onClose} />;
  if (step === 'code')
    return (
      <MicrosoftNewDialog
        email={f.microsoftEmail}
        onUnavailable={f.codeUnavailable}
        onBack={f.back}
        onClose={onClose}
      />
    );
  if (step === 'blocked')
    return (
      <MicrosoftBlockedDialog
        email={f.microsoftEmail}
        work={discovered?.microsoftAccount !== 'personal'}
        onManual={f.typeServers}
        onBack={f.back}
        onClose={onClose}
      />
    );

  const password = !oauth && !(jmap && draft.useToken) && (
    <Field
      label={known && takesAppPassword(known) ? a.form.appPassword : a.form.password}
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
  );

  const testButton = (
    <TextButton
      className={s.start}
      onPress={() => void runTest()}
      isDisabled={!base || testRunning || save.isPending}
    >
      {a.form.test}
    </TextButton>
  );

  return (
    <>
      <FormDialog
        open
        title={account ? a.form.editTitle(account.name) : a.form.addTitle}
        submitLabel={submitLabel}
        pending={save.isPending || testRunning || detect.isPending || redirecting !== null}
        canSubmit={addressStep ? email !== '' && redirecting === null : base}
        error={error}
        onSubmit={() => (addressStep ? detect.mutate(email) : void submit())}
        onClose={onClose}
        extraAction={
          <>
            {adding && (
              <BackButton
                onPress={f.back}
                isDisabled={save.isPending || testRunning || detect.isPending || redirecting !== null}
              />
            )}
            {!adding && oauth === null && testButton}
          </>
        }
      >
        {test && <TestResult test={test} />}
        <>
          <Field
            label={a.form.email}
            type="email"
            value={draft.email}
            onChange={(v) => set('email', v)}
            autoComplete="off"
            autoFocus={adding && (addressStep || !discovered)}
            // Looked up: another address is another lookup, one step back.
            isDisabled={!adding || (!addressStep && discovered !== null)}
            error={detectError}
          />
          {addressStep && (
            <TextButton className={s.start} onPress={f.typeServers} isDisabled={detect.isPending}>
              {a.form.manual}
            </TextButton>
          )}
          {redirecting && (
            <p role="status" className={s.hintBox}>
              {a.form.redirecting(a.mail.oauth(redirecting))}
            </p>
          )}
          {!addressStep && discovered && !jmap && !redirecting && !known && (
            <p role="status" className={s.hintBox}>
              {a.form.detected(a.form.sources[discovered.source] ?? discovered.source, discovered.domain)}
            </p>
          )}
          {known && <ProviderHelp provider={known} />}
          {!addressStep && (
            <>
              {adding && password}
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
                  hint={words?.senderHint ?? a.form.senderHint}
                />
              </div>
              {!adding && password}
              {/* One's own accounts do not say that they have one: it shows once the server asks for it. */}
              {!oauth && (account?.smtp_own_password || f.smtpPasswordError || draft.smtpPassword) && (
                <Field
                  label={a.form.smtpPassword}
                  type="password"
                  value={draft.smtpPassword}
                  onChange={(v) => {
                    set('smtpPassword', v);
                    f.setSmtpPasswordError(null);
                  }}
                  autoComplete="new-password"
                  hint={a.form.passwordKeep}
                  error={f.smtpPasswordError}
                />
              )}
              <div className={s.fieldGroup}>
                <span className={s.fieldLabel}>{a.form.color}</span>
                <ColorPicker value={draft.color} onChange={(c) => set('color', c)} />
              </div>
              {!adding && own && (
                <Check label={a.form.unified} checked={draft.unified} onChange={(v) => set('unified', v)} />
              )}
              {/* Typed by hand, the servers are the form: there is nothing to fold them back to. */}
              {!jmap && (!adding || discovered !== null) && (
                <TextButton
                  className={s.start}
                  onPress={() => setShowServer((v) => !v)}
                  aria-expanded={showServer}
                >
                  {showServer ? a.form.serverHide : a.form.serverShow}
                </TextButton>
              )}
              {adding && showServer && !known && (
                <Segmented
                  legend={a.form.protocol}
                  value={draft.protocol}
                  options={protocolOptions}
                  onChange={(v) => set('protocol', v)}
                />
              )}
              {adding && jmap && (
                <Field
                  label={a.form.jmapUrl}
                  type="url"
                  value={draft.jmapUrl}
                  onChange={(v) => set('jmapUrl', v)}
                  hint={a.form.jmapUrlHint}
                  error={jmapAddress ? a.form.jmapUrlNeeded(jmapAddress.host, jmapAddress.url) : null}
                  autoComplete="off"
                />
              )}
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
              {!jmap && showServer && <ServerFields draft={draft} set={set} locked={oauth !== null} />}
              {adding && testButton}
              {own && account && <AliasList accountId={account.id} />}
            </>
          )}
        </>
      </FormDialog>
    </>
  );
}

function probeLine(label: string, probe: Probe, okText?: string) {
  return (
    <li key={label} className={s.probe}>
      <Status tone={probe.ok ? 'ok' : 'bad'} text>
        {probe.ok
          ? okText
            ? `${label} : ${okText}`
            : a.test.ok(label)
          : a.test.failed(label, probe.code, codeText(probe.code))}
      </Status>
      {!probe.ok && probe.error && (
        <p className={s.hintBox}>{encryptionText(probe.error) ?? plainMessage(probe.error)}</p>
      )}
    </li>
  );
}

function TestResult({ test }: { test: Test }) {
  if (test.state === 'jmap') {
    const needsAddress = !test.probe.ok && jmapAddressNeeded(test.probe.error) !== null;
    return (
      <ul className={s.probes} aria-label={a.test.title}>
        {needsAddress ? (
          <li className={s.probe}>
            <Status tone="bad" text>
              {a.test.jmapAddressNeeded}
            </Status>
          </li>
        ) : (
          probeLine(a.test.jmap, test.probe, a.test.jmapOk)
        )}
        {test.sessionUrl && !needsAddress && (
          <li className={s.hintBox}>{a.test.jmapSession(test.sessionUrl)}</li>
        )}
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
