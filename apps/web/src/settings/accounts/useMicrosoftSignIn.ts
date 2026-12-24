// Signing a personal Microsoft account in with a code (specs/api/oauth.md, "Sign-in with a code"): the code to show,
// then the wait, then the first connection of the mailbox. The screens only draw what this returns: the first-run
// page and the dialogs of Réglages.
import { type CallResult, type RouteById, route } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { codeOf, statusOf } from './errors.ts';
import { ownAccounts } from './scope.ts';

export type MicrosoftCode = CallResult<RouteById<'oauth.deviceStart'>>;
type Status = CallResult<RouteById<'oauth.deviceCheck'>>;
export type MicrosoftFailure = {
  error: Extract<Status, { status: 'failed' }>['error'] | 'not_configured';
  signedInAs?: string | undefined;
  expected?: string | undefined;
};

export type MicrosoftState =
  | { step: 'preparing' }
  | { step: 'code'; code: MicrosoftCode }
  /** Microsoft said yes: the mailbox is being opened. */
  | { step: 'connecting' }
  /** The account is there, but Outlook.com does not let other apps in yet. */
  | { step: 'imapOff'; accountId: string }
  | { step: 'failed'; failure: MicrosoftFailure };

const FAILURES = new Set(['not_configured', 'account_not_found', 'limit', 'provider']);

export function useMicrosoftSignIn({
  accountId,
  onUnavailable,
  onDone,
}: {
  /** The account signed in again; absent, a new one. */
  accountId?: string | undefined;
  /** This server has no app for the code: another way is taken instead of a message. */
  onUnavailable?: (() => void) | undefined;
  onDone: (accountId: string) => void;
}) {
  const qc = useQueryClient();
  const [state, setState] = useState<MicrosoftState>({ step: 'preparing' });
  const [attempt, setAttempt] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  /** Opens the mailbox: the one thing that can still be wrong is IMAP, off by default at Outlook.com. */
  const connect = useCallback(
    async (id: string) => {
      setState({ step: 'connecting' });
      // No answer is not a refusal: the account is there and its state shows in the list.
      const r = await ownAccounts.mail.reconnect(id).catch(() => null);
      void qc.invalidateQueries({ queryKey: ownAccounts.mail.key });
      if (gone.current) return;
      if (r?.connection === 'failed' && r.code === 'ms_imap_disabled_personal')
        setState({ step: 'imapOff', accountId: id });
      else done.current(id);
    },
    [qc],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies(attempt): each attempt takes a new code
  useEffect(() => {
    let over = false;
    let id: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    const fail = (failure: MicrosoftFailure) => {
      over = true;
      setState({ step: 'failed', failure });
    };
    const check = async () => {
      if (over || checking || !id) return;
      checking = true;
      clearTimeout(timer);
      let wait = 5;
      try {
        const r = await api.call(route('oauth.deviceCheck'), { params: { id } });
        if (over) return;
        if (r.status === 'failed') return fail(r);
        if (r.status === 'done') {
          over = true;
          void connect(r.accountId);
          return;
        }
        wait = r.retryAfter;
      } catch (err) {
        if (over) return;
        // Not known any more: the server restarted, or another window took a new code. Anything else is the network.
        if (statusOf(err) === 404) return fail({ error: 'expired' });
      } finally {
        checking = false;
      }
      timer = setTimeout(() => void check(), wait * 1000);
    };
    // Back from Microsoft's page: a browser slows the timers of a window nobody looks at.
    const back = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const cancel = (flow: string) =>
      void api.call(route('oauth.deviceCancel'), { params: { id: flow } }).catch(() => undefined);

    setState({ step: 'preparing' });
    api.call(route('oauth.deviceStart'), { body: accountId ? { accountId } : {} }).then(
      (code) => {
        if (over) return cancel(code.id);
        id = code.id;
        setState({ step: 'code', code });
        timer = setTimeout(() => void check(), code.interval * 1000);
      },
      (err: unknown) => {
        if (over) return;
        const code = codeOf(err) ?? '';
        if (code === 'not_configured' && unavailable.current) {
          over = true;
          return unavailable.current();
        }
        fail({ error: (FAILURES.has(code) ? code : 'provider') as MicrosoftFailure['error'] });
      },
    );
    document.addEventListener('visibilitychange', back);
    return () => {
      if (!over && id) cancel(id);
      over = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [accountId, attempt, connect]);

  return {
    state,
    restart: () => setAttempt((n) => n + 1),
    /** After IMAP was allowed at Outlook.com: no new code is needed. */
    retry: () => {
      if (state.step === 'imapOff') void connect(state.accountId);
    },
  };
}
