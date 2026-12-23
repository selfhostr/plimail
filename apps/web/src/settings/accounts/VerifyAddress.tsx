// Réglages > Comptes: the proof that the user receives mail at an account's address. The server mails a code
// through the instance's own email (never the account's SMTP server) and reads it back from the mailbox itself:
// the account says `checking` meanwhile, and each step comes with an event on `/ws`. Only when the server did
// not find the code (`code`) is it typed here.
import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import type { Account } from '../../app/api.ts';
import { api } from '../../app/api.ts';
import { usePushUp } from '../../app/push.ts';
import { Field, FormDialog, TextButton } from '../kit/Kit.tsx';
import { codeOf } from './errors.ts';
import { a } from './strings.ts';

const ACCOUNTS = ['accounts.list'] as const;
/** While the socket is down no event says that the server found the code. */
const POLL_MS = 5_000;

export function verifyError(err: unknown): string {
  const code = codeOf(err);
  return (code && a.verify.errors[code]) || a.verify.errors.default || '';
}

/** Sends a code; resolves once the accounts say what the server does with it. */
export function useSendCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (account: Account) =>
      api.call(route('accounts.sendVerification'), { params: { id: account.id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ACCOUNTS }),
  });
}

/** Reads the accounts again now and then while an address is being verified and the socket is down. */
export function useVerificationPoll(accounts: readonly Account[] | undefined) {
  const qc = useQueryClient();
  const pushUp = usePushUp();
  const busy = !pushUp && (accounts?.some((x) => x.verified === false && x.verification) ?? false);
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: ACCOUNTS }), POLL_MS);
    return () => clearInterval(timer);
  }, [busy, qc]);
}

/** `checking`, then `done` when the address was seen unverified on this page; null when there is nothing to say. */
export function useAddressCheck(account: Account | undefined): 'checking' | 'done' | null {
  const [wasUnverified, setWasUnverified] = useState(false);
  if (account?.verified === false && !wasUnverified) setWasUnverified(true);
  const state =
    account?.verified === false
      ? account.verification === 'checking'
        ? 'checking'
        : null
      : account?.verified && wasUnverified
        ? 'done'
        : null;
  useAnnounce(state && a.verify[state]);
  return state;
}

/** Types the code the server did not find. Closes by itself if the server finds it after all. */
export function VerifyAddressDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const resend = useSendCode();
  const confirm = useMutation({
    mutationFn: () =>
      api.call(route('accounts.confirmVerification'), { params: { id: account.id }, body: { code } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ACCOUNTS });
      onClose();
    },
    onError: (err) => setError(verifyError(err)),
  });
  const over = account.verified === true || account.verification === 'checking';
  useEffect(() => {
    if (over) onClose();
  }, [over, onClose]);

  return (
    <FormDialog
      open
      title={a.verify.title(account.email_address)}
      submitLabel={a.verify.confirm}
      pending={resend.isPending || confirm.isPending}
      canSubmit={code.trim().length > 0}
      error={error}
      onSubmit={() => confirm.mutate()}
      onClose={onClose}
      extraAction={
        <TextButton
          onPress={() =>
            resend.mutate(account, {
              onSuccess: () => {
                setCode('');
                setError(null);
              },
              onError: (err) => setError(verifyError(err)),
            })
          }
          isDisabled={resend.isPending}
        >
          {a.verify.resend}
        </TextButton>
      }
    >
      <Field
        label={a.verify.code}
        value={code}
        onChange={setCode}
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
      />
    </FormDialog>
  );
}
