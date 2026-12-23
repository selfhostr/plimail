// Administration > Utilisateurs: the list, or the person the address names (`/settings/admin/users#<id>`), so that
// Back works. A person's page holds what an administrator does for them: whether two-factor is required of them, and
// their mail, CalDAV and CardDAV accounts (specs/api/admin.md#admin-user-accounts), on the screens the person has.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, useMe } from '../../app/api.ts';
import { CaldavGroup, CarddavGroup } from '../../settings/accounts/DavAccounts.tsx';
import { codeOf } from '../../settings/accounts/errors.ts';
import { MailAccounts } from '../../settings/accounts/MailAccounts.tsx';
import { AccountsScopeContext } from '../../settings/accounts/scope.ts';
import { Select } from '../../settings/Controls.tsx';
import { Empty, ErrorText, Grid, Group, Loading, Row, Status } from '../../settings/kit/Kit.tsx';
import { k } from '../../settings/kit/strings.ts';
import page from '../../settings/SettingsPage.module.css';
import s from '../Admin.module.css';
import { isForbidden } from '../queries.ts';
import { Setting } from '../Setting.tsx';
import {
  USERS,
  UserAvatar,
  UserMenu,
  UserStatus,
  UsersSection,
  UserTags,
  userFacts,
  useUserActions,
} from '../UsersSection.tsx';
import { personAccounts } from './accounts.ts';
import { type Guard, useIdentity } from './identity.tsx';
import { adu } from './strings.ts';

const userKey = (id: string) => ['adminAccounts.getUser', { id }] as const;

function usePerson(id: string) {
  return useQuery({
    queryKey: userKey(id),
    queryFn: ({ signal }) => api.call(route('adminAccounts.getUser'), { params: { id } }, { signal }),
    retry: false,
  });
}

type PersonDetail = NonNullable<ReturnType<typeof usePerson>['data']>;

function TwoFactor({ person, guard }: { person: PersonDetail; guard: Guard }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (exempt: boolean) =>
      guard(() => api.call(route('adminAccounts.setMfa'), { params: { id: person.id }, body: { exempt } })),
    // Also after a refusal: they may just have turned theirs on.
    onSettled: () => qc.invalidateQueries({ queryKey: userKey(person.id) }),
  });
  if (person.totpEnabled)
    return (
      <Row label={adu.mfaOn}>
        <Status tone="ok" text>
          {adu.mfaActive}
        </Status>
      </Row>
    );
  const exempt = save.isPending ? save.variables : person.mfaExempt;
  const error = save.error && (adu.refusals[codeOf(save.error) ?? ''] ?? adu.mfaFailed);
  return (
    <Setting label={adu.mfa} hint={exempt ? adu.mfaUntil : undefined} error={error}>
      {(aria) => (
        <Select
          aria-label={aria['aria-label']}
          value={exempt ? 'exempt' : 'general'}
          options={[
            { value: 'general' as const, label: adu.mfaGeneral(person.mfaEnforced) },
            { value: 'exempt' as const, label: adu.mfaExempt },
          ]}
          onChange={(v) => save.mutate(v === 'exempt')}
        />
      )}
    </Setting>
  );
}

function Person({ person }: { person: PersonDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const self = useMe().data?.user.id === person.id;
  const { guard, dialog } = useIdentity();
  const actions = useUserActions(() => void navigate({ ...USERS, hash: '' }));
  const title = useRef<HTMLHeadingElement>(null);
  // Another page: the reader starts at its title, as after any navigation.
  useEffect(() => title.current?.focus(), []);
  const gone = useCallback(
    () => void qc.invalidateQueries({ queryKey: userKey(person.id) }),
    [qc, person.id],
  );
  const scope = useMemo(() => personAccounts(person.id, guard, gone), [person.id, guard, gone]);
  return (
    <>
      <div className={s.orgHead}>
        <UserAvatar user={person} />
        <div className={s.person}>
          <h2 ref={title} tabIndex={-1} className={s.orgTitle}>
            {person.username}
            <UserTags user={person} self={self} />
          </h2>
          <p className={s.facts}>{userFacts(person, true)}</p>
        </div>
        <UserStatus user={person} />
        <UserMenu user={person} self={self} onAction={actions.act(person)} />
      </div>
      {actions.said}
      <Grid>
        <div className={s.wholeLabel}>
          <Group title={adu.security} wide>
            <TwoFactor person={person} guard={guard} />
          </Group>
        </div>
        <AccountsScopeContext value={scope}>
          <MailAccounts />
          <CaldavGroup />
          <CarddavGroup />
        </AccountsScopeContext>
      </Grid>
      {actions.dialogs}
      {dialog}
    </>
  );
}

function UserPage({ id, onForbidden }: { id: string; onForbidden: () => void }) {
  const person = usePerson(id);
  useEffect(() => {
    if (isForbidden(person.error)) onForbidden();
  }, [person.error, onForbidden]);
  const gone = person.isError && codeOf(person.error) === 'user_gone';
  return (
    <>
      <Link {...USERS} className={page.back}>
        <span aria-hidden="true">‹</span> {adu.back}
      </Link>
      {person.isPending ? (
        <Loading />
      ) : gone ? (
        <Empty>{adu.gone}</Empty>
      ) : person.data ? (
        <Person person={person.data} />
      ) : (
        !isForbidden(person.error) && <ErrorText>{k.loadError}</ErrorText>
      )}
    </>
  );
}

export function UsersPage({ onForbidden }: { onForbidden: () => void }) {
  const hash = useRouterState({ select: (state) => state.location.hash });
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  useEffect(() => {
    if (hash) setCameFrom(hash);
  }, [hash]);
  return hash ? (
    <UserPage key={hash} id={hash} onForbidden={onForbidden} />
  ) : (
    <UsersSection onForbidden={onForbidden} cameFrom={cameFrom} />
  );
}
