import { ApiError, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useMe } from '../../app/api.ts';
import { formatDate } from '../../i18n/core.ts';
import { ErrorText, Field, FormDialog, kit, Row, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { d } from './strings.ts';

function dateOf(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : formatDate(t, { day: 'numeric', month: 'long', year: 'numeric' });
}

function deleteError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'wrong_code' || err.code === 'code_required') return d.wrongCode;
    if (err.code === 'no_password') return d.noPassword;
    if (err.status === 400 || err.status === 403) return d.wrongPassword;
    if (err.status === 409) return d.lastAdmin;
    if (err.status === 429) return d.tooMany;
  }
  return d.deleteError;
}

/**
 * « Supprimer mon compte Plimail »: password, the two-factor code when it is on, and the typed word, then a grace
 * period that can be cancelled.
 */
export function DeleteAccount() {
  const qc = useQueryClient();
  const totp = useMe().data?.user.totpEnabled === true;
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [word, setWord] = useState('');
  const status = useQuery({
    queryKey: ['auth.deletionStatus'],
    retry: false,
    queryFn: ({ signal }) => api.call(route('auth.deletionStatus'), {}, { signal }),
  });
  const reset = () => {
    setOpen(false);
    setPassword('');
    setCode('');
    setWord('');
  };
  const schedule = useMutation({
    mutationFn: () =>
      api.call(route('auth.scheduleDeletion'), {
        body: { password, confirmation: 'supprimer', ...(totp ? { code: code.trim() } : {}) },
      }),
    onSuccess: (r) => {
      qc.setQueryData(['auth.deletionStatus'], r);
      reset();
    },
  });
  const cancel = useMutation({
    mutationFn: () => api.call(route('auth.cancelDeletion'), {}),
    onSuccess: () => qc.setQueryData(['auth.deletionStatus'], { scheduledFor: null }),
  });
  const scheduledFor = status.data?.scheduledFor ?? null;
  const close = () => {
    reset();
    schedule.reset();
  };

  return (
    <div className={kit.card}>
      <Row
        label={scheduledFor ? d.scheduled(dateOf(scheduledFor)) : d.deleteRow}
        info={scheduledFor ? d.scheduledHint : d.deleteHint}
      >
        {scheduledFor ? (
          <TextButton isDisabled={cancel.isPending} onPress={() => cancel.mutate()}>
            {cancel.isPending ? k.pending : d.cancelDeletion}
          </TextButton>
        ) : (
          <TextButton danger onPress={() => setOpen(true)}>
            {d.deleteAction}
          </TextButton>
        )}
      </Row>
      {cancel.isError && <ErrorText>{d.cancelError}</ErrorText>}
      <FormDialog
        open={open}
        title={d.deleteDialogTitle}
        intro={d.deleteDialogIntro}
        submitLabel={d.deleteConfirm}
        pending={schedule.isPending}
        canSubmit={
          password !== '' && (!totp || code.trim() !== '') && word.trim().toLowerCase() === d.typeWord
        }
        error={schedule.isError ? deleteError(schedule.error) : null}
        onSubmit={() => schedule.mutate()}
        onClose={close}
      >
        <Field
          label={d.password}
          hint={d.passwordHint}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          autoFocus
        />
        {totp && <Field label={d.codeLabel} value={code} onChange={setCode} autoComplete="one-time-code" />}
        <Field label={d.typeLabel} value={word} onChange={setWord} autoComplete="off" />
      </FormDialog>
    </div>
  );
}
