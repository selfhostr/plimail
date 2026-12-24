// « Confirm it is you » with a passkey (`passkeys.confirmVerify`): beside the password or the code, for who has neither
// at hand. Shown only to someone who has a passkey, in a browser that can use it.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { getAssertion, passkeysSupported } from '../../screens/auth/passkey.ts';
import { ErrorText, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { codeOf, statusOf } from './errors.ts';
import { sec } from './strings.ts';

const t = sec.passkeys;

function confirmError(err: unknown): string | null {
  // Closing the browser's own window is an answer, not an error.
  if (err instanceof DOMException) return err.name === 'NotAllowedError' ? null : t.confirmFailed;
  if (statusOf(err) === 429) return t.errors.tooMany;
  if (codeOf(err) === 'challenge') return t.errors.challenge;
  if (codeOf(err) === 'means_too_new') return t.tooNew;
  return t.confirmFailed;
}

export function PasskeyConfirm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const supported = passkeysSupported();
  const status = useQuery({
    queryKey: ['passkeys.status'],
    queryFn: ({ signal }) => api.call(route('passkeys.status'), {}, { signal }),
    enabled: supported,
  });
  const list = useQuery({
    queryKey: ['passkeys.list'],
    queryFn: ({ signal }) => api.call(route('passkeys.list'), {}, { signal }),
    enabled: supported,
  });
  const confirm = useMutation({
    mutationFn: async () => {
      const { options } = await api.call(route('passkeys.confirmOptions'));
      const response = await getAssertion(options);
      return api.call(route('passkeys.confirmVerify'), { body: { response } });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin.backupReauth'] });
      onDone();
    },
  });
  if (!supported || !status.data?.available || !list.data?.passkeys.length) return null;
  const error = confirm.error && confirmError(confirm.error);
  return (
    <>
      <TextButton isDisabled={confirm.isPending} onPress={() => confirm.mutate()}>
        {confirm.isPending ? k.pending : t.confirm}
      </TextButton>
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}
