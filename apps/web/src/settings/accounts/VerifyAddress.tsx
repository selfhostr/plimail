// Réglages > Comptes: prove that the user receives mail at an account's address. The server mails a code
// through the instance's own email (never the account's SMTP server); the user types it back here.
import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { Field, FormDialog, TextButton } from '../kit/Kit.tsx';
import { codeOf } from './errors.ts';
import type { MailAccount } from './scope.ts';
import { a } from './strings.ts';

function sendError(err: unknown): string {
  const code = codeOf(err);
  return (code && a.verify.errors[code]) || a.verify.errors.default || '';
}

export function VerifyAddressDialog({ account, onClose }: { account: MailAccount; onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: () => api.call(route('accounts.sendVerification'), { params: { id: account.id } }),
    onSuccess: () => {
      setSent(true);
      setError(null);
    },
    onError: (err) => setError(sendError(err)),
  });
  const confirm = useMutation({
    mutationFn: () =>
      api.call(route('accounts.confirmVerification'), { params: { id: account.id }, body: { code } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['accounts.list'] });
      onClose();
    },
    onError: (err) => {
      if (codeOf(err) === 'verification_not_pending' || codeOf(err) === 'verification_attempts')
        setSent(false);
      setError(sendError(err));
    },
  });

  // The server may read the code from the mailbox itself: once the address is verified, the dialog closes.
  useEffect(() => {
    if (!sent) return;
    const timer = setInterval(() => {
      api
        .call(route('accounts.list'), {})
        .then((list) => {
          if (list.find((x) => x.id === account.id)?.verified) {
            void qc.invalidateQueries({ queryKey: ['accounts.list'] });
            onClose();
          }
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [sent, account.id, qc, onClose]);

  return (
    <FormDialog
      open
      title={a.verify.title(account.email_address)}
      intro={sent ? a.verify.sent(account.email_address) : a.verify.intro(account.email_address)}
      submitLabel={sent ? a.verify.confirm : a.verify.send}
      pending={send.isPending || confirm.isPending}
      canSubmit={!sent || code.trim().length > 0}
      error={error}
      onSubmit={() => (sent ? confirm.mutate() : send.mutate())}
      onClose={onClose}
      extraAction={
        sent ? (
          <TextButton onPress={() => send.mutate()} isDisabled={send.isPending}>
            {a.verify.resend}
          </TextButton>
        ) : undefined
      }
    >
      {sent && (
        <Field
          label={a.verify.code}
          value={code}
          onChange={setCode}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
        />
      )}
    </FormDialog>
  );
}
