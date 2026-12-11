import { route } from '@plimail/client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { createError, isUnavailable } from '../../qr/errors.ts';
import { type Created, PairDialog } from '../../qr/PairDialog.tsx';
import { qr } from '../../qr/strings.ts';
import { Field, FormDialog, Group, PrimaryButton, Row } from '../kit/Kit.tsx';

/** Réglages > Sécurité > Appareils: connect a phone by showing a QR code (flow A of QR sign-in). */
export function PhonesGroup() {
  const [created, setCreated] = useState<Created | null>(null);
  const [soon, setSoon] = useState(false);
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  // A device token outlives the session that creates it: the server wants the current password.
  const create = useMutation({
    mutationFn: () => api.call(route('auth.qrPairCreate'), { body: { currentPassword: password } }),
    onSuccess: (c) => {
      setAsking(false);
      setPassword('');
      setCreated(c);
    },
    // A server without the routes answers 404: the button says so instead of opening a broken screen.
    onError: (err) => {
      if (isUnavailable(err)) {
        setAsking(false);
        setPassword('');
        setSoon(true);
      }
    },
  });
  const close = () => {
    setAsking(false);
    setPassword('');
    create.reset();
  };
  return (
    <Group title={qr.pair.group} wide>
      <Row label={qr.pair.row} info={qr.pair.info}>
        <PrimaryButton isDisabled={soon} onPress={() => setAsking(true)}>
          {soon ? qr.soon : qr.pair.button}
        </PrimaryButton>
      </Row>
      {asking && (
        <FormDialog
          open
          title={qr.pair.passwordTitle}
          intro={qr.pair.passwordIntro}
          submitLabel={qr.pair.passwordSubmit}
          pending={create.isPending}
          canSubmit={password !== ''}
          error={create.isError && !isUnavailable(create.error) ? createError(create.error) : null}
          onSubmit={() => create.mutate()}
          onClose={close}
        >
          <Field
            label={qr.pair.password}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
            autoFocus
          />
        </FormDialog>
      )}
      {created && <PairDialog initial={created} onClose={() => setCreated(null)} />}
    </Group>
  );
}
