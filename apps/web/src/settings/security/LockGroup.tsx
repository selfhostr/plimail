import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { autoLockMs } from '../../app/autoLock.ts';
import { Select } from '../Controls.tsx';
import { ConfirmDialog, Field, FormDialog, Group, Row, TextButton } from '../kit/Kit.tsx';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';
import { statusOf } from './errors.ts';
import { sec } from './strings.ts';

const l = sec.lock;
const PIN_RE = /^\d{4,6}$/;
const MINUTES = [0, 1, 5, 15, 20, 30, 60] as const;

function pinError(err: unknown): string {
  const status = statusOf(err);
  if (status === 403) return l.errors.wrongCurrent;
  if (status === 400) return l.errors.format;
  if (status === 429) return sec.password.errors.rate_limited;
  return l.errors.other;
}

function PinDialog({ hasPin, onClose }: { hasPin: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api.call(route('auth.setLockPin'), { body: { pin: next, ...(hasPin ? { currentPin: current } : {}) } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['auth.me'] });
      onClose();
    },
  });
  const mismatch = again !== '' && again !== next;
  return (
    <FormDialog
      open
      title={hasPin ? l.changeTitle : l.setTitle}
      submitLabel={hasPin ? l.change : l.set}
      pending={save.isPending}
      canSubmit={PIN_RE.test(next) && again === next && (!hasPin || current !== '')}
      error={save.isError ? pinError(save.error) : null}
      onSubmit={() => save.mutate()}
      onClose={onClose}
    >
      {hasPin && (
        <Field
          label={l.current}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={current}
          onChange={setCurrent}
          autoFocus
        />
      )}
      <Field
        label={l.next}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        value={next}
        onChange={setNext}
        autoFocus={!hasPin}
      />
      <Field
        label={l.confirm}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        value={again}
        onChange={setAgain}
        error={mismatch ? l.mismatch : null}
      />
    </FormDialog>
  );
}

function RemoveDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const patch = usePatchPreferences();
  const [current, setCurrent] = useState('');
  const remove = useMutation({
    mutationFn: () => api.call(route('auth.removeLockPin'), { body: { currentPin: current } }),
    onSuccess: async () => {
      // Without a PIN the lock could not be opened again.
      patch.mutate({ autoLockMinutes: '0' });
      await queryClient.invalidateQueries({ queryKey: ['auth.me'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={l.removeTitle}
      body={l.removeBody}
      confirmLabel={l.remove}
      pending={remove.isPending}
      canConfirm={current !== ''}
      error={remove.isError ? pinError(remove.error) : null}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      <Field
        label={l.current}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        value={current}
        onChange={setCurrent}
        autoFocus
      />
    </ConfirmDialog>
  );
}

/** Réglages > Sécurité: the lock PIN and the idle time after which the screen locks by itself. */
export function LockGroup({ hasPin }: { hasPin: boolean }) {
  const [dialog, setDialog] = useState<'set' | 'remove' | null>(null);
  const prefs = usePreferencesQuery();
  const patch = usePatchPreferences();
  const minutes = autoLockMs(prefs.data?.autoLockMinutes) / 60_000;
  const value = (MINUTES as readonly number[]).includes(minutes) ? minutes : 0;
  return (
    <Group title={l.title}>
      <Row label={l.pin}>
        <TextButton onPress={() => setDialog('set')}>{hasPin ? l.change : l.set}</TextButton>
        {hasPin && (
          <TextButton danger onPress={() => setDialog('remove')}>
            {l.remove}
          </TextButton>
        )}
      </Row>
      <Row label={l.delay} hint={hasPin ? undefined : l.needPin}>
        <Select<number>
          aria-label={l.delay}
          value={value}
          onChange={(m) => patch.mutate({ autoLockMinutes: String(m) })}
          options={MINUTES.map((m) => ({ value: m, label: m === 0 ? l.never : l.after(m) }))}
        />
      </Row>
      {dialog === 'set' && <PinDialog hasPin={hasPin} onClose={() => setDialog(null)} />}
      {dialog === 'remove' && <RemoveDialog onClose={() => setDialog(null)} />}
    </Group>
  );
}
