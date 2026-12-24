// The administrator's confirmation of who they are (`admin.backupConfirm`, five minutes), asked when an action on
// someone's account needs it: the action waits for the dialog, then goes on.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { formatDate } from '../../i18n/core.ts';
import { codeOf } from '../../settings/accounts/errors.ts';
import { Field, FormDialog, Loading } from '../../settings/kit/Kit.tsx';
import { PasskeyConfirm } from '../../settings/security/PasskeyConfirm.tsx';
import { backupError } from '../BackupSection.tsx';
import { useBackupConfirm, useBackupReauth } from '../queries.ts';
import { ad } from '../strings.ts';
import { adu } from './strings.ts';

const b = ad.backup;

function IdentityDialog({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const state = useBackupReauth();
  const confirm = useBackupConfirm();
  const [secret, setSecret] = useState('');
  const kind = state.data?.reauth;
  const totp = kind === 'totp';
  const usable = totp || kind === 'password';
  // Set less than an hour ago: it confirms nothing yet. Said before asking, with the hour, rather than after a refusal.
  const waitUntil = usable ? state.data?.newUntil : undefined;
  return (
    <FormDialog
      open
      title={b.confirmTitle}
      submitLabel={b.confirm}
      pending={confirm.isPending}
      canSubmit={usable && !waitUntil && secret.trim() !== ''}
      error={confirm.error ? backupError(confirm.error) : null}
      onClose={onCancel}
      extraAction={kind && kind !== 'oidc' && <PasskeyConfirm onDone={onDone} />}
      onSubmit={() =>
        confirm.mutate(totp ? { totpCode: secret.trim() } : { password: secret }, { onSuccess: onDone })
      }
    >
      {state.isPending ? (
        <Loading />
      ) : waitUntil ? (
        <p role="status">{tooNewText(kind === 'totp' ? 'totp' : 'password', waitUntil)}</p>
      ) : usable ? (
        <Field
          key={kind}
          label={totp ? b.totp : b.password}
          type={totp ? 'text' : 'password'}
          value={secret}
          onChange={setSecret}
          autoComplete={totp ? 'one-time-code' : 'current-password'}
          {...(totp && { inputMode: 'numeric' as const })}
          autoFocus
        />
      ) : (
        <p>{kind === 'totpSetup' ? adu.totpSetup : adu.noPassword}</p>
      )}
    </FormDialog>
  );
}

/** « Possible à partir de 15:40 », and the means that works now: for a password or an authenticator set an hour ago. */
export function tooNewText(kind: 'password' | 'totp', until: string): string {
  const time = formatDate(until, { hour: '2-digit', minute: '2-digit' });
  return `${adu.tooNew[kind](time)} ${adu.tooNew.passkey}`;
}

export type Guard = <T>(run: () => Promise<T>) => Promise<T>;

/** `guard` runs a call, asks who is there when the server wants to know, and runs it again. */
export function useIdentity() {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const waiting = useRef<((confirmed: boolean) => void)[]>([]);
  const answer = (confirmed: boolean) => {
    setAsking(false);
    for (const go of waiting.current.splice(0)) go(confirmed);
  };
  const guard: Guard = useCallback(
    async (run) => {
      try {
        return await run();
      } catch (err) {
        if (codeOf(err) !== 'reauth_required') throw err;
        void qc.invalidateQueries({ queryKey: ['admin.backupReauth'] });
        const confirmed = await new Promise<boolean>((resolve) => {
          waiting.current.push(resolve);
          setAsking(true);
        });
        if (!confirmed) throw err;
        return run();
      }
    },
    [qc],
  );
  return {
    guard,
    dialog: asking ? <IdentityDialog onDone={() => answer(true)} onCancel={() => answer(false)} /> : null,
  };
}
