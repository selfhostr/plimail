// What the screens show of a Microsoft account: the code to type at Microsoft for a personal one, and why nothing
// can be done here yet for one this server has no app for. `useMicrosoft*` give the words and the one button that
// comes next; the dialog below and the first-run page place them.
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useMe } from '../../app/api.ts';
import { kit, Status, TextButton } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { navigation, oauthStartHref } from './oauthParams.ts';
import { StepDialog, type StepView } from './StepDialog.tsx';
import { useAccountsScope } from './scope.ts';
import { a } from './strings.ts';
import { signInsQuery } from './useAccountForm.ts';
import { type MicrosoftFailure, useMicrosoftSignIn } from './useMicrosoftSignIn.ts';

const m = a.microsoft;
/** The title of the group in the administration, the same in every language. */
const MICROSOFT_365 = 'Microsoft 365';

const { wrongAccount, ...plainErrors } = a.oauth.errors;

function failureText({ error, signedInAs, expected }: MicrosoftFailure): string {
  if (error === 'wrong_account' && signedInAs && expected) return wrongAccount(signedInAs, expected);
  const own: Record<string, string | undefined> = m.errors;
  return own[error] ?? (plainErrors as Record<string, string | undefined>)[error] ?? plainErrors.failed;
}

/** Copies the code. Without a clipboard (plain HTTP), it selects it: Ctrl+C does the rest. */
function CodeLine({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      if (node) window.getSelection()?.selectAllChildren(node);
    }
  };
  return (
    <div className={s.codeLine}>
      <output ref={setNode} className={s.code} aria-label={m.code}>
        {code}
      </output>
      <TextButton onPress={() => void copy()}>{copied ? m.copied : m.copy}</TextButton>
    </div>
  );
}

/**
 * A work account does not take the code: with the server's own app it goes to Microsoft's page, else an administrator
 * has to set that app up first.
 */
function WorkAccount({ from, onActivate }: { from: 'settings' | 'app'; onActivate: () => void }) {
  const signIns = useQuery(signInsQuery());
  const isAdmin = useMe().data?.user.isAdmin === true;
  if (signIns.isPending) return null;
  if (signIns.data?.microsoft.configured)
    return (
      <p className={s.workLine}>
        {m.workAsk}
        <TextButton onPress={() => navigation.go(oauthStartHref('microsoft', { from }))}>
          {m.workGo}
        </TextButton>
      </p>
    );
  return (
    <p className={s.workLine}>
      {isAdmin ? m.workLineAdmin : m.workLine}
      {isAdmin && <TextButton onPress={onActivate}>{m.activate}</TextButton>}
    </p>
  );
}

/** What a new account has beside the code: the way of the work accounts, and another way without an app for the code. */
export type NewMicrosoft = { from: 'settings' | 'app'; onActivate: () => void; onUnavailable: () => void };

export function useMicrosoftCode(opts: {
  /** The address to sign in with; empty when none was typed. */
  email: string;
  accountId?: string | undefined;
  fresh?: NewMicrosoft | undefined;
  onDone: (accountId: string) => void;
}): StepView {
  const { state, restart, retry } = useMicrosoftSignIn({ ...opts, onUnavailable: opts.fresh?.onUnavailable });
  // Not under an address that is known to be a personal one.
  const work = opts.fresh && !opts.email && <WorkAccount {...opts.fresh} />;
  switch (state.step) {
    case 'preparing':
      return {
        body: (
          <Status tone="busy" live>
            {m.preparing}
          </Status>
        ),
        action: null,
      };
    case 'code': {
      const { userCode, verificationUri } = state.code;
      return {
        body: (
          <>
            <p className={s.say}>{opts.email ? m.how(opts.email) : m.howNew}</p>
            <CodeLine code={userCode} />
            <Status tone="busy" live>
              {m.waiting}
            </Status>
            {work}
          </>
        ),
        action: { label: m.open, run: () => void window.open(verificationUri, '_blank', 'noopener') },
      };
    }
    case 'connecting':
      return {
        body: (
          <Status tone="busy" live>
            {m.connecting}
          </Status>
        ),
        action: null,
      };
    case 'imapOff':
      return {
        body: (
          <div role="alert" className={s.fieldGroup}>
            <strong className={s.say}>{m.imapOff}</strong>
            <p className={s.say}>{m.imapHow}</p>
            <a
              className={`${kit.textBtn} ${s.linkBtn} ${s.start}`}
              href="https://outlook.live.com/mail/"
              target="_blank"
              rel="noreferrer noopener"
            >
              {m.openOutlook}
            </a>
          </div>
        ),
        action: { label: m.retry, run: retry },
      };
    case 'failed':
      return {
        body: (
          <>
            <p role="alert" className={s.say}>
              {failureText(state.failure)}
            </p>
            {work}
          </>
        ),
        action: { label: state.failure.error === 'expired' ? m.newCode : m.restart, run: restart },
      };
  }
}

/** A Microsoft address this server cannot sign in: who can change that, and the way there for an administrator. */
export function useMicrosoftBlocked({
  email,
  work,
  onManual,
  onActivate,
}: {
  email: string;
  work: boolean;
  /** The mailbox is elsewhere after all: its servers, typed by hand. */
  onManual: () => void;
  /** An administrator goes to Administration > Services et clés > Microsoft 365. */
  onActivate: () => void;
}): StepView {
  const { own, words } = useAccountsScope();
  const isAdmin = useMe().data?.user.isAdmin === true;
  const text = words ? words.microsoft : !work ? m.personalOff : isAdmin ? m.workAdmin(email) : m.work(email);
  return {
    body: (
      <p role="status" className={s.say}>
        {text}
      </p>
    ),
    ...(own && work && isAdmin
      ? {
          action: { label: m.activate, run: onActivate },
          extra: <TextButton onPress={onManual}>{m.manual}</TextButton>,
        }
      : { action: { label: m.manual, run: onManual } }),
  };
}

/** Opens the settings of the instance's own Microsoft app, and lights them up. */
function openMicrosoftSettings(navigate: (to: { to: string; params: { page: string } }) => unknown) {
  void navigate({ to: '/settings/admin/$page', params: { page: 'services' } });
  void import('../search/reveal.ts').then(({ reveal }) =>
    reveal({ name: MICROSOFT_365, group: MICROSOFT_365 }),
  );
}

/** The first-run page and the dialog both leave for the administration: what they close first is theirs. */
export function useActivate(leave: () => void): () => void {
  const navigate = useNavigate();
  return () => {
    leave();
    openMicrosoftSettings(navigate as never);
  };
}

export function MicrosoftBlockedDialog({
  onBack,
  onClose,
  ...opts
}: Omit<Parameters<typeof useMicrosoftBlocked>[0], 'onActivate'> & {
  onBack: () => void;
  onClose: () => void;
}) {
  const view = useMicrosoftBlocked({ ...opts, onActivate: useActivate(onClose) });
  return <StepDialog title={a.form.addMicrosoft} view={view} onBack={onBack} onClose={onClose} />;
}

/** A new personal account. */
export function MicrosoftNewDialog({
  email,
  onUnavailable,
  onBack,
  onClose,
}: {
  email: string;
  onUnavailable: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const onActivate = useActivate(onClose);
  const view = useMicrosoftCode({
    email,
    fresh: { from: 'settings', onActivate, onUnavailable },
    onDone: onClose,
  });
  return <StepDialog title={a.form.addMicrosoft} view={view} onBack={onBack} onClose={onClose} />;
}

/** An account signed in again. */
export function MicrosoftCodeDialog({
  email,
  accountId,
  onClose,
}: {
  email: string;
  accountId: string;
  onClose: () => void;
}) {
  const view = useMicrosoftCode({ email, accountId, onDone: onClose });
  return <StepDialog title={m.again(email)} view={view} onClose={onClose} />;
}
