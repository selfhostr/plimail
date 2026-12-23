// The first-run page: address, automatic lookup, password, connection test, folders, first sync. The
// detect, test and create steps are `useAccountForm`, the same logic as Réglages > Comptes; this file only
// draws them as a page and adds the folder choice and the first sync.
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { api } from '../app/api.ts';
import { DavOfferFields, useDavOffer } from '../settings/accounts/DavOffer.tsx';
import {
  type MicrosoftView,
  openMicrosoftSettings,
  useMicrosoftBlocked,
  useMicrosoftCode,
} from '../settings/accounts/MicrosoftSignIn.tsx';
import { OAuthResultNotice } from '../settings/accounts/oauth.tsx';
import { a } from '../settings/accounts/strings.ts';
import { useAccountForm } from '../settings/accounts/useAccountForm.ts';
import { InfoTip } from '../settings/kit/InfoTip.tsx';
import { useOnline } from '../status/useOnline.ts';
import { t } from '../strings.ts';
import { FoldersStep } from './FoldersStep.tsx';
import s from './Onboarding.module.css';
import { ServerStep } from './ServerStep.tsx';
import { SyncStep } from './SyncStep.tsx';
import { ThemeStep } from './ThemeStep.tsx';
import { WelcomeStep } from './WelcomeStep.tsx';

type Step = 'welcome' | 'address' | 'server' | 'folders' | 'sync' | 'theme';
const order: readonly Step[] = ['welcome', 'address', 'server', 'folders', 'sync', 'theme'];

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
  const [manual, setManual] = useState(false);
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
  const { draft, set, detect, discovered, test, testRunning, save } = form;
  const redirecting = form.redirecting;

  const submitAddress = (e: FormEvent) => {
    e.preventDefault();
    const email = draft.email.trim();
    detect.mutate(email, {
      onSuccess: (r) => {
        // Google and Microsoft: the browser is already leaving for the provider's own page.
        if (r.signIn === 'redirect') return;
        setManual(false);
        setStep('server');
      },
      onError: (err) => {
        // A bad address or a rate limit is said on this step; anything else leaves the servers to type.
        const status = (err as { status?: number }).status;
        if (status === 400 || status === 429) return;
        setManual(true);
        setStep('server');
      },
    });
  };

  /** Back from the sync step after an error: the account does not work, so it goes and the form returns. */
  const restart = () => {
    if (accountId)
      void api.call(route('accounts.delete'), { params: { id: accountId } }).catch(() => undefined);
    setAccountId(null);
    void queryClient.invalidateQueries({ queryKey: ['accounts.list'] });
    setStep('server');
  };

  const toAddress = () => {
    form.changeAddress();
    setStep('address');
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
        <OAuthResultNotice />
        {step === 'welcome' && <WelcomeStep onStart={() => setStep('address')} onSkip={onDone} />}
        {step === 'theme' && <ThemeStep onDone={onDone} />}
        {step !== 'welcome' && step !== 'theme' && (
          <>
            <h1 className={s.title}>{step === 'sync' ? t.onboarding.syncTitle : t.onboarding.title}</h1>
            <p className={s.sub}>
              {step === 'address'
                ? t.onboarding.sub
                : step === 'folders'
                  ? t.onboarding.folders
                  : draft.email}
            </p>
          </>
        )}
        {step === 'address' && (
          <form className={s.form} onSubmit={submitAddress} aria-label={t.onboarding.steps[0]}>
            <div className={s.row}>
              <span className={s.lbl}>
                <span className={s.labelLine}>
                  {t.onboarding.address}
                  <InfoTip>{t.onboarding.addressHint}</InfoTip>
                </span>
              </span>
              <input
                className={s.input}
                type="email"
                autoComplete="email"
                required
                aria-label={t.onboarding.address}
                aria-invalid={form.detectError ? true : undefined}
                placeholder={t.onboarding.addressPlaceholder}
                value={draft.email}
                onChange={(e) => set('email', e.target.value)}
              />
            </div>
            {form.detectError && (
              <p role="alert" className={s.error}>
                {form.detectError}
              </p>
            )}
            {!online && <p className={s.error}>{t.offline.banner}</p>}
            <div className={s.actions}>
              <Button
                variant="primary"
                type="submit"
                isDisabled={detect.isPending || !online || redirecting !== null}
              >
                {redirecting
                  ? a.form.redirecting(a.mail.oauth(redirecting))
                  : detect.isPending
                    ? t.onboarding.searching
                    : t.onboarding.next}
              </Button>
              <Button onPress={() => setStep('theme')}>{t.onboarding.skip}</Button>
            </div>
          </form>
        )}
        {step === 'server' && form.step === 'code' && (
          <MicrosoftCodeStep
            email={draft.email.trim()}
            onBack={toAddress}
            onDone={(id) => {
              setAccountId(id);
              setByCode(true);
              setStep('folders');
            }}
          />
        )}
        {step === 'server' && form.step === 'blocked' && (
          <MicrosoftBlockedStep
            email={draft.email.trim()}
            work={discovered?.microsoftAccount !== 'personal'}
            onManual={() => {
              form.typeServers();
              setManual(true);
            }}
            onChangeAddress={toAddress}
            onLeave={onLeave}
          />
        )}
        {step === 'server' && form.step === 'details' && (
          <ServerStep
            draft={draft}
            set={set}
            email={draft.email.trim()}
            test={test}
            busy={testRunning || save.isPending}
            manual={manual}
            lookupFailed={manual && form.detectError !== null}
            source={discovered ? (a.form.sources[discovered.source] ?? discovered.source) : null}
            host={discovered?.provider ?? null}
            onSubmit={() => {
              // A name is needed to save; the address is the default one.
              if (!draft.name.trim()) set('name', draft.email.trim());
              void form.submit();
            }}
            onBack={toAddress}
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

/** A step of Microsoft's, in the rows of this page. */
function MicrosoftStep({ view, back }: { view: MicrosoftView; back?: () => void }) {
  return (
    <div className={s.microsoft}>
      {view.body}
      <div className={s.actions}>
        {back && <Button onPress={back}>{t.onboarding.back}</Button>}
        {view.extra}
        {view.action && (
          <Button variant="primary" onPress={view.action.run}>
            {view.action.label}
          </Button>
        )}
      </div>
    </div>
  );
}

function MicrosoftCodeStep({
  onBack,
  ...opts
}: {
  email: string;
  onBack: () => void;
  onDone: (accountId: string) => void;
}) {
  return <MicrosoftStep view={useMicrosoftCode(opts)} back={onBack} />;
}

function MicrosoftBlockedStep({
  onLeave,
  ...opts
}: {
  email: string;
  work: boolean;
  onManual: () => void;
  onChangeAddress: () => void;
  onLeave: () => void;
}) {
  const navigate = useNavigate();
  const view = useMicrosoftBlocked({
    ...opts,
    onActivate: () => {
      onLeave();
      openMicrosoftSettings(navigate as never);
    },
  });
  return <MicrosoftStep view={view} />;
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
