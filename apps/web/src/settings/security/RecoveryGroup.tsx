// Réglages > Sécurité > « Adresse de secours »: where reset links, sign-in codes and security notices go
// (`auth.getRecoveryEmail`, `auth.updateRecoveryEmail`). A new address only becomes active once the link mailed to it
// is opened, so « En attente » is a state of its own; the password (or a passkey confirmation) is asked for every
// change except cancelling a pending one.
import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useAccounts } from '../../app/api.ts';
import {
  ConfirmDialog,
  ErrorText,
  Field,
  FormDialog,
  Group,
  Loading,
  Note,
  Row,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { statusOf } from './errors.ts';
import { PasskeyConfirm } from './PasskeyConfirm.tsx';
import { recoveryEmailKey, useRecoveryEmail } from './recoveryEmail.ts';
import { looksLikeAddress, recoveryError } from './recoveryErrors.ts';
import { sec } from './strings.ts';

const r = sec.address;

/** Calls the route; the password only when there is one (a passkey confirmation of the session stands in for it). */
function update(email: string | null, password: string) {
  return api.call(route('auth.updateRecoveryEmail'), {
    body: password === '' ? { email } : { email, currentPassword: password },
  });
}

/** A confirmation by passkey that has run out: the password is asked again. */
const lapsed = (err: unknown) => statusOf(err) === 403;

/** Every address of the person's own mailboxes in this Plimail, lower case. */
function useOwnAddresses(): Set<string> {
  const accounts = useAccounts().data ?? [];
  const out = new Set<string>();
  for (const a of accounts) {
    out.add(a.email_address.trim().toLowerCase());
    for (const alias of a.aliases ?? []) out.add(alias.email.trim().toLowerCase());
  }
  return out;
}

type Mode = 'add' | 'change' | 'resend';

function AddressDialog({
  mode,
  active,
  initial,
  hasPassword,
  onClose,
  onSent,
}: {
  mode: Mode;
  active: string | null;
  initial: string;
  hasPassword: boolean;
  onClose: () => void;
  onSent: (email: string) => void;
}) {
  const [email, setEmail] = useState(initial);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const own = useOwnAddresses();
  const typed = email.trim().toLowerCase();
  const same = typed !== '' && typed === active;
  const send = useMutation({
    mutationFn: () => update(typed, password),
    onSuccess: () => onSent(typed),
    onError: (err) => {
      if (lapsed(err)) setConfirmed(false);
    },
  });
  return (
    <FormDialog
      open
      title={mode === 'add' ? r.addTitle : mode === 'change' ? r.changeTitle : r.resendTitle}
      intro={r.dialogIntro}
      submitLabel={r.submit}
      pending={send.isPending}
      canSubmit={looksLikeAddress(email) && !same && (password !== '' || confirmed)}
      error={send.isError ? recoveryError(send.error) : null}
      onSubmit={() => send.mutate()}
      onClose={onClose}
      extraAction={!confirmed && <PasskeyConfirm onDone={() => setConfirmed(true)} />}
    >
      <Field
        label={r.email}
        type="email"
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={setEmail}
        error={same ? r.sameAsCurrent : null}
        autoFocus={mode !== 'resend'}
      />
      {own.has(typed) && !same && <Note>{r.ownMailbox}</Note>}
      {!hasPassword && !confirmed && <Note>{r.errors.no_password}</Note>}
      {hasPassword && !confirmed && (
        <Field
          label={r.password}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          autoFocus={mode === 'resend'}
        />
      )}
    </FormDialog>
  );
}

function RemoveDialog({
  hasPassword,
  onClose,
  onDone,
}: {
  hasPassword: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const remove = useMutation({
    mutationFn: () => update(null, password),
    onSuccess: onDone,
    onError: (err) => {
      if (lapsed(err)) setConfirmed(false);
    },
  });
  return (
    <ConfirmDialog
      open
      title={r.removeTitle}
      body={r.removeBody}
      confirmLabel={r.removeConfirm}
      pending={remove.isPending}
      canConfirm={password !== '' || confirmed}
      error={remove.isError ? recoveryError(remove.error) : null}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      {hasPassword && !confirmed && (
        <Field
          label={r.password}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          autoFocus
        />
      )}
      {!hasPassword && !confirmed && <Note>{r.errors.no_password}</Note>}
      {!confirmed && <PasskeyConfirm onDone={() => setConfirmed(true)} />}
    </ConfirmDialog>
  );
}

export function RecoveryGroup({ hasPassword }: { hasPassword: boolean }) {
  const queryClient = useQueryClient();
  const recovery = useRecoveryEmail();
  const [dialog, setDialog] = useState<Mode | 'remove' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: recoveryEmailKey });
  // Cancelling asks for nothing: saving the address already in force again drops the change waiting for its link.
  const cancel = useMutation({
    mutationFn: () => update(recovery.data?.email ?? null, ''),
    onSuccess: () => {
      setSaid(r.cancelled);
      return refresh();
    },
  });
  const close = () => setDialog(null);
  const data = recovery.data;
  return (
    <Group title={r.title} info={r.intro}>
      {recovery.isPending ? (
        <Loading />
      ) : recovery.isError || !data ? (
        <ErrorText>{r.loadError}</ErrorText>
      ) : (
        <>
          <Row label={r.current} hint={data.email ?? r.none}>
            {data.email === null ? (
              <TextButton aria-label={r.add} onPress={() => setDialog('add')}>
                {k.add}
              </TextButton>
            ) : (
              <>
                <TextButton aria-label={r.change} onPress={() => setDialog('change')}>
                  {sec.password.change}
                </TextButton>
                <TextButton danger aria-label={r.remove} onPress={() => setDialog('remove')}>
                  {r.removeConfirm}
                </TextButton>
              </>
            )}
          </Row>
          {data.pendingEmail !== null && (
            <Row label={r.pendingLabel} hint={r.pending(data.pendingEmail)}>
              <TextButton isDisabled={cancel.isPending} onPress={() => setDialog('resend')}>
                {r.resend}
              </TextButton>
              <TextButton
                aria-label={r.cancelPending}
                isDisabled={cancel.isPending}
                onPress={() => cancel.mutate()}
              >
                {k.cancel}
              </TextButton>
            </Row>
          )}
          {cancel.isError && <ErrorText>{recoveryError(cancel.error)}</ErrorText>}
        </>
      )}
      <div role="status" className={said ? undefined : 'sr-only'}>
        {said && <Note>{said}</Note>}
      </div>
      {(dialog === 'add' || dialog === 'change' || dialog === 'resend') && data && (
        <AddressDialog
          mode={dialog}
          active={data.email}
          initial={dialog === 'resend' ? (data.pendingEmail ?? '') : ''}
          hasPassword={hasPassword}
          onClose={close}
          onSent={(email) => {
            close();
            setSaid(r.sent(email));
            void refresh();
          }}
        />
      )}
      {dialog === 'remove' && (
        <RemoveDialog
          hasPassword={hasPassword}
          onClose={close}
          onDone={() => {
            close();
            setSaid(r.removed);
            void refresh();
          }}
        />
      )}
    </Group>
  );
}
