// Réglages > Comptes: the proof that the user receives mail at an account's address. The server mails a code
// through the instance's own email (never the account's SMTP server) and reads it back from the mailbox itself:
// the account says `checking` meanwhile, and each step comes with an event on `/ws`. Only when the server did
// not find the code (`code`) is it typed here.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import { usePushUp } from '../../app/push.ts';
import { Field, FormDialog, TextButton } from '../kit/Kit.tsx';
import { codeOf } from './errors.ts';
import { type MailAccount, useAccountsScope } from './scope.ts';
import { a } from './strings.ts';

/** While the socket is down no event says that the server found the code. */
const POLL_MS = 5_000;

export function verifyError(err: unknown): string {
  const code = codeOf(err);
  return (code && a.verify.errors[code]) || a.verify.errors.default || '';
}

/** Sends a code; resolves once the accounts say what the server does with it. */
export function useSendCode() {
  const qc = useQueryClient();
  const { mail } = useAccountsScope();
  return useMutation({
    mutationFn: (account: MailAccount) => mail.verify(account.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: mail.key }),
  });
}

/**
 * Reads the accounts again now and then while an address is being verified and the socket is down. Someone else's
 * are read again anyway (`poll`).
 */
export function useVerificationPoll(accounts: readonly MailAccount[] | undefined) {
  const qc = useQueryClient();
  const pushUp = usePushUp();
  const { own, mail } = useAccountsScope();
  const [key] = mail.key;
  const busy = own && !pushUp && (accounts?.some((x) => x.verified === false && x.verification) ?? false);
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: [key] }), POLL_MS);
    return () => clearInterval(timer);
  }, [busy, key, qc]);
}

/** `checking`, then `done` when the address was seen unverified on this page; null when there is nothing to say. */
export function useAddressCheck(account: MailAccount | undefined): 'checking' | 'done' | null {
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
export function VerifyAddressDialog({ account, onClose }: { account: MailAccount; onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { mail } = useAccountsScope();
  const resend = useSendCode();
  const confirm = useMutation({
    mutationFn: async () => mail.confirm?.(account.id, code),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: mail.key });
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
