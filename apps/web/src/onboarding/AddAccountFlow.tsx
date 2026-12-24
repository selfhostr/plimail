// The first-run page: who hosts the mailbox, how to get in, the folders, the first sync. The steps up to the account are
// `useAccountForm` and the same pieces as Réglages > Comptes (ProviderChoice, GoogleStep, MicrosoftSignIn); this file
// draws them as a page and adds the folder choice and the first sync.
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../app/api.ts';
import { DavOfferFields, useDavOffer } from '../settings/accounts/DavOffer.tsx';
import { googleStep } from '../settings/accounts/GoogleStep.tsx';
import { useActivate, useMicrosoftBlocked, useMicrosoftCode } from '../settings/accounts/MicrosoftSignIn.tsx';
import { OAuthResultNotice } from '../settings/accounts/oauth.tsx';
import { ProviderChoice } from '../settings/accounts/ProviderChoice.tsx';
import type { StepView } from '../settings/accounts/StepDialog.tsx';
import { a } from '../settings/accounts/strings.ts';
import { useAccountForm } from '../settings/accounts/useAccountForm.ts';
import { Field } from '../settings/kit/Kit.tsx';
import { useOnline } from '../status/useOnline.ts';
import { t } from '../strings.ts';
import { FoldersStep } from './FoldersStep.tsx';
import s from './Onboarding.module.css';
import { ServerStep } from './ServerStep.tsx';
import { SyncStep } from './SyncStep.tsx';
import { ThemeStep } from './ThemeStep.tsx';
import { WelcomeStep } from './WelcomeStep.tsx';

/** `account`: the steps of `useAccountForm`, two on the left of the page (which account, then how to get in). */
type Step = 'welcome' | 'account' | 'folders' | 'sync' | 'theme';
const LEFT = ['welcome', 'which', 'account', 'folders', 'sync', 'theme'] as const;

export function AddAccountFlow({
  onDone,
  onLeave,
}: {
  onDone: () => void;
  /** Another page takes over before an account was added. */
  onLeave: () => void;
}) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [step, setStep] = useState<Step>('welcome');
  const [accountId, setAccountId] = useState<string | null>(null);
  // Signed in at Microsoft: no password was given that could open a calendar.
  const [byCode, setByCode] = useState(false);
  const form = useAccountForm(
    null,
    (acc) => {
      setAccountId(acc.id);
      void queryClient.invalidateQueries({ queryKey: ['accounts.list'] });
      setStep('folders');
    },
    { addAnyway: false, from: 'app' },
  );
  const { draft, set, detect, discovered, test, testRunning, save, redirecting } = form;
  const choosing = step === 'account' && (form.step === 'provider' || form.step === 'address');

  /** Back from the sync step after an error: the account does not work, so it goes and the form returns. */
  const restart = () => {
    if (accountId)
      void api.call(route('accounts.delete'), { params: { id: accountId } }).catch(() => undefined);
    setAccountId(null);
    void queryClient.invalidateQueries({ queryKey: ['accounts.list'] });
    setStep('account');
  };

  // The button that was pressed is gone with its step: the keyboard and the screen reader go on from the title, unless
  // the new step has taken them to its field.
  const title = useRef<HTMLHeadingElement>(null);
  const shown = `${step} ${form.step}`;
  const last = useRef(shown);
  useEffect(() => {
    if (last.current === shown) return;
    last.current = shown;
    if (!document.activeElement || document.activeElement === document.body) title.current?.focus();
  }, [shown]);

  const index = LEFT.indexOf(choosing ? 'which' : step);
  return (
    <div className={s.page}>
      <aside className={s.rail}>
        <span className={s.brand}>Plimail</span>
        <ol className={s.steps} aria-label={t.onboarding.stepsLabel}>
          {LEFT.map((id, i) => (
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
        <OAuthResultNotice />
        {step === 'welcome' && <WelcomeStep onStart={() => setStep('account')} onSkip={onDone} />}
        {step === 'theme' && <ThemeStep onDone={onDone} />}
        {step !== 'welcome' && step !== 'theme' && (
          <>
            <h1 ref={title} tabIndex={-1} className={s.title}>
              {step === 'sync' ? t.onboarding.syncTitle : t.onboarding.title}
            </h1>
            {(step !== 'account' || form.step === 'provider' || form.step === 'details') && (
              <p className={s.sub}>
                {step === 'account' && form.step === 'provider'
                  ? t.onboarding.sub
                  : step === 'folders'
                    ? t.onboarding.folders
                    : draft.email}
              </p>
            )}
          </>
        )}
        {step === 'account' && form.step === 'provider' && (
          <div className={s.pane}>
            <div className={s.choice}>
              <ProviderChoice onChoose={(p) => void form.choose(p)} />
            </div>
            {redirecting && <p role="status">{a.form.redirecting(a.mail.oauth(redirecting))}</p>}
            {!online && <p className={s.error}>{t.offline.banner}</p>}
            <div className={s.actions}>
              <Button onPress={() => setStep('welcome')}>{t.onboarding.back}</Button>
              <Button onPress={() => setStep('theme')}>{t.onboarding.skip}</Button>
            </div>
          </div>
        )}
        {step === 'account' && form.step === 'address' && (
          <StepPage
            label={t.onboarding.steps[1] ?? ''}
            back={form.back}
            view={{
              body: (
                <>
                  <Field
                    label={t.onboarding.address}
                    type="email"
                    autoComplete="email"
                    autoFocus
                    placeholder={t.onboarding.addressPlaceholder}
                    value={draft.email}
                    onChange={(v) => set('email', v)}
                  />
                  {form.detectError && (
                    <p role="alert" className={s.error}>
                      {form.detectError}
                    </p>
                  )}
                  {!online && <p className={s.error}>{t.offline.banner}</p>}
                </>
              ),
              action: {
                label: redirecting
                  ? a.form.redirecting(a.mail.oauth(redirecting))
                  : detect.isPending
                    ? t.onboarding.searching
                    : t.onboarding.next,
                run: () => detect.mutate(draft.email.trim()),
                disabled: draft.email.trim() === '' || !online,
              },
              pending: detect.isPending || redirecting !== null,
            }}
          />
        )}
        {step === 'account' && form.step === 'google' && (
          <StepPage label={a.form.addGoogle} view={googleStep(form)} back={form.back} />
        )}
        {step === 'account' && form.step === 'code' && (
          <MicrosoftCodeStep
            email={form.microsoftEmail}
            onUnavailable={form.codeUnavailable}
            onLeave={onLeave}
            onBack={form.back}
            onDone={(id) => {
              setAccountId(id);
              setByCode(true);
              setStep('folders');
            }}
          />
        )}
        {step === 'account' && form.step === 'blocked' && (
          <MicrosoftBlockedStep
            email={form.microsoftEmail}
            work={discovered?.microsoftAccount !== 'personal'}
            onManual={form.typeServers}
            onLeave={onLeave}
            onBack={form.back}
          />
        )}
        {step === 'account' && form.step === 'details' && (
          <ServerStep
            draft={draft}
            set={set}
            email={draft.email.trim()}
            test={test}
            busy={testRunning || save.isPending}
            manual={form.showServer}
            lookupFailed={form.detectError !== null}
            source={discovered ? (a.form.sources[discovered.source] ?? discovered.source) : null}
            onSubmit={() => void form.submit()}
            onBack={form.back}
          />
        )}
        {step === 'folders' && accountId && (
          <>
            {!byCode && <DavOfferSection accountId={accountId} />}
            <FoldersStep accountId={accountId} onDone={() => setStep('sync')} />
          </>
        )}
        {step === 'sync' && accountId && (
          <SyncStep accountId={accountId} onOpen={() => setStep('theme')} onRestart={restart} />
        )}
      </main>
    </div>
  );
}

/** A step the dialog of Réglages has too, on this page. */
function StepPage({ label, view, back }: { label: string; view: StepView; back: () => void }) {
  return (
    <form
      className={s.pane}
      aria-label={label}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!view.pending && view.action && !view.action.disabled) view.action.run();
      }}
    >
      {view.body}
      <div className={s.actions}>
        <Button onPress={back} isDisabled={view.pending ?? false}>
          {t.onboarding.back}
        </Button>
        {view.extra}
        {view.action && (
          <Button variant="primary" type="submit" isDisabled={view.pending || view.action.disabled || false}>
            {view.action.label}
          </Button>
        )}
      </div>
    </form>
  );
}

function MicrosoftCodeStep({
  onBack,
  onLeave,
  onUnavailable,
  ...opts
}: {
  email: string;
  onBack: () => void;
  onLeave: () => void;
  onUnavailable: () => void;
  onDone: (accountId: string) => void;
}) {
  const onActivate = useActivate(onLeave);
  const view = useMicrosoftCode({ ...opts, fresh: { from: 'app', onActivate, onUnavailable } });
  return <StepPage label={a.form.addMicrosoft} view={view} back={onBack} />;
}

function MicrosoftBlockedStep({
  onBack,
  onLeave,
  ...opts
}: {
  email: string;
  work: boolean;
  onManual: () => void;
  onBack: () => void;
  onLeave: () => void;
}) {
  const view = useMicrosoftBlocked({ ...opts, onActivate: useActivate(onLeave) });
  return <StepPage label={a.form.addMicrosoft} view={view} back={onBack} />;
}

/** The calendar and contacts of the new account, offered unticked above the folders. */
function DavOfferSection({ accountId }: { accountId: string }) {
  const offer = useDavOffer(accountId);
  if (offer.nothing && !offer.found?.authFailed) return null;
  return (
    <section className={s.form} aria-label={a.davOffer.title}>
      <DavOfferFields offer={offer} />
      {offer.ticked && (
        <div className={s.actions}>
          <Button onPress={() => offer.enable.mutate()} isDisabled={offer.enable.isPending || !offer.ready}>
            {a.davOffer.enable}
          </Button>
        </div>
      )}
    </section>
  );
}
