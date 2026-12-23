// What the screens show of a Microsoft account: the code to type at Microsoft for a personal one, and why nothing
// can be done here yet for one this server has no app for. `useMicrosoft*` give the words and the one button that
// comes next; the dialog below and the first-run page place them.
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useMe } from '../../app/api.ts';
import { FormDialog, kit, Status, TextButton } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { useAccountsScope } from './scope.ts';
import { a } from './strings.ts';
import { type MicrosoftFailure, useMicrosoftSignIn } from './useMicrosoftSignIn.ts';

const m = a.microsoft;
/** The title of the group in the administration, the same in every language. */
const MICROSOFT_365 = 'Microsoft 365';

/** One step of the way: what it says, and the button that goes on. */
export type MicrosoftView = {
  body: ReactNode;
  action: { label: string; run: () => void } | null;
  extra?: ReactNode;
};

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

export function useMicrosoftCode(opts: {
  email: string;
  accountId?: string | undefined;
  onDone: (accountId: string) => void;
}): MicrosoftView {
  const { state, restart, retry } = useMicrosoftSignIn(opts);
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
            <p className={s.say}>{m.how(opts.email)}</p>
            <CodeLine code={userCode} />
            <Status tone="busy" live>
              {m.waiting}
            </Status>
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
          <p role="alert" className={s.say}>
            {failureText(state.failure)}
          </p>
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
  onChangeAddress,
  onActivate,
}: {
  email: string;
  work: boolean;
  /** The mailbox is elsewhere after all: its servers, typed by hand. */
  onManual: () => void;
  onChangeAddress: () => void;
  /** An administrator goes to Administration > Services et clés > Microsoft 365. */
  onActivate: () => void;
}): MicrosoftView {
  const { own, words } = useAccountsScope();
  const isAdmin = useMe().data?.user.isAdmin === true;
  const text = words ? words.microsoft : !work ? m.personalOff : isAdmin ? m.workAdmin(email) : m.work(email);
  return {
    body: (
      <p role="status" className={s.say}>
        {text}
      </p>
    ),
    action:
      own && work && isAdmin
        ? { label: m.activate, run: onActivate }
        : { label: a.form.changeAddress, run: onChangeAddress },
    ...(work && { extra: <TextButton onPress={onManual}>{m.manual}</TextButton> }),
  };
}

function MicrosoftDialog({
  title,
  view,
  onClose,
}: {
  title: string;
  view: MicrosoftView;
  onClose: () => void;
}) {
  return (
    <FormDialog
      open
      title={title}
      submitLabel={view.action?.label ?? m.open}
      canSubmit={view.action !== null}
      onSubmit={() => view.action?.run()}
      onClose={onClose}
      extraAction={view.extra}
    >
      {view.body}
    </FormDialog>
  );
}

/** Opens the settings of the instance's own Microsoft app, and lights them up. */
export function openMicrosoftSettings(navigate: (to: { to: string; params: { page: string } }) => unknown) {
  void navigate({ to: '/settings/admin/$page', params: { page: 'services' } });
  void import('../search/reveal.ts').then(({ reveal }) =>
    reveal({ name: MICROSOFT_365, group: MICROSOFT_365 }),
  );
}

export function MicrosoftBlockedDialog({
  onClose,
  ...opts
}: Omit<Parameters<typeof useMicrosoftBlocked>[0], 'onActivate'> & { onClose: () => void }) {
  const navigate = useNavigate();
  const view = useMicrosoftBlocked({
    ...opts,
    onActivate: () => {
      onClose();
      openMicrosoftSettings(navigate as never);
    },
  });
  return <MicrosoftDialog title={a.form.addTitle} view={view} onClose={onClose} />;
}

/** Adds a personal Microsoft account, or signs one in again (`account`). */
export function MicrosoftCodeDialog({
  email,
  accountId,
  onClose,
}: {
  email: string;
  accountId?: string | undefined;
  onClose: () => void;
}) {
  const view = useMicrosoftCode({ email, accountId, onDone: onClose });
  return (
    <MicrosoftDialog title={accountId ? m.again(email) : a.form.addTitle} view={view} onClose={onClose} />
  );
}
