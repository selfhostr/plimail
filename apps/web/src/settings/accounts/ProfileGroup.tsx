/** Réglages > Comptes: the name the others see (PATCH /api/auth/profile), shown in the chat. */
import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, useMe } from '../../app/api.ts';
import { Field, Group, Note, PrimaryButton, Row } from '../kit/Kit.tsx';
import { a } from './strings.ts';

export function ProfileGroup() {
  const me = useMe().data?.user;
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => setName(me?.displayName ?? ''), [me?.displayName]);
  const save = useMutation({
    mutationFn: () =>
      api.call(route('auth.updateProfile'), {
        body: { displayName: name.trim() === '' ? null : name.trim() },
      }),
    onSuccess: () => {
      setSaved(true);
      void qc.invalidateQueries({ queryKey: ['auth.me'] });
      // The name is shown in the chat too.
      void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('chat.') });
    },
  });
  if (!me) return null;
  const unchanged = name.trim() === (me.displayName ?? '');
  return (
    <Group title={a.profile.title}>
      <Row label={a.profile.label} hint={a.profile.hint} stacked>
        <Field
          label={a.profile.label}
          value={name}
          placeholder={a.profile.placeholder(me.username)}
          autoComplete="name"
          onChange={(v) => {
            setName(v);
            setSaved(false);
          }}
        />
        <PrimaryButton isDisabled={unchanged || save.isPending} onPress={() => save.mutate()}>
          {a.profile.save}
        </PrimaryButton>
      </Row>
      <div role="status">
        {saved && <Note>{a.profile.saved}</Note>}
        {save.isError && <Note>{a.profile.failed}</Note>}
      </div>
    </Group>
  );
}
