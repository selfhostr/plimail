import { route } from '@plimail/client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { createError, isUnavailable } from '../../qr/errors.ts';
import { type Created, PairDialog } from '../../qr/PairDialog.tsx';
import { qr } from '../../qr/strings.ts';
import { ErrorText, Group, Row, TextButton } from '../kit/Kit.tsx';

/** Réglages > Sécurité > Appareils: connect a phone by showing a QR code (flow A of QR sign-in). */
export function PhonesGroup() {
  const [created, setCreated] = useState<Created | null>(null);
  const [soon, setSoon] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.call(route('auth.qrPairCreate')),
    onMutate: () => setError(null),
    onSuccess: setCreated,
    // A server without the routes answers 404: the button says so instead of opening a broken screen.
    onError: (err) => (isUnavailable(err) ? setSoon(true) : setError(createError(err))),
  });
  return (
    <Group title={qr.pair.group}>
      <Row label={qr.pair.row} info={qr.pair.info}>
        <TextButton isDisabled={soon || create.isPending} onPress={() => create.mutate()}>
          {soon ? qr.soon : qr.pair.button}
        </TextButton>
      </Row>
      {error && <ErrorText>{error}</ErrorText>}
      {created && <PairDialog initial={created} onClose={() => setCreated(null)} />}
    </Group>
  );
}
