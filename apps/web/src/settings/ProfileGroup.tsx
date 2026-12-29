/** Réglages > Général: what the others see of the user in the Messagerie, their name (PATCH /api/auth/profile) and photo. */
import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Suspense, useEffect, useState } from 'react';
import { api, useMe } from '../app/api.ts';
import { lazy } from '../app/lazyFile.tsx';
import { useMember } from '../screens/chat/api.ts';
import { a } from './accounts/strings.ts';
import { ErrorText, Group, kit, PrimaryButton, Row, Status, TextButton } from './kit/Kit.tsx';

const PhotoDialog = lazy(() =>
  import('../screens/chat/PhotoDialog.tsx').then((m) => ({ default: m.PhotoDialog })),
);

export function ProfileGroup() {
  const me = useMe().data?.user;
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  const [photo, setPhoto] = useState(false);
  const self = useMember(me?.id);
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
      <Row label={a.profile.label}>
        {saved && unchanged && (
          <Status tone="ok" live>
            {a.profile.saved}
          </Status>
        )}
        <form
          className={kit.saving}
          onSubmit={(e) => {
            e.preventDefault();
            if (!unchanged && !save.isPending) save.mutate();
          }}
        >
          <input
            type="text"
            className={kit.input}
            aria-label={a.profile.label}
            value={name}
            placeholder={a.profile.placeholder(me.username)}
            autoComplete="name"
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
          />
          {!unchanged && (
            <PrimaryButton type="submit" isDisabled={save.isPending}>
              {a.profile.save}
            </PrimaryButton>
          )}
        </form>
      </Row>
      {save.isError && <ErrorText>{a.profile.failed}</ErrorText>}
      <Row label={a.profile.photo}>
        <TextButton aria-label={`${a.profile.change} : ${a.profile.photo}`} onPress={() => setPhoto(true)}>
          {a.profile.change}
        </TextButton>
      </Row>
      {photo && (
        <Suspense fallback={null}>
          <PhotoDialog
            name={me.displayName || me.username}
            current={self?.photoUrl || null}
            onClose={() => setPhoto(false)}
          />
        </Suspense>
      )}
    </Group>
  );
}
