import { useEffect, useState } from 'react';
import { Segmented } from '../settings/Controls.tsx';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Grid,
  Group,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { copy, InviteDialog } from './InviteDialog.tsx';
import type { InviteRow, RegistrationMode } from './proposedRoutes.ts';
import {
  errorText,
  isForbidden,
  registrationMode,
  useAdminSettings,
  useDeleteInvite,
  useInvites,
  useSetRegistrationMode,
} from './queries.ts';
import { ad, dayTime, within } from './strings.ts';

/** The link the invite mail carries (`<APP_URL>/register?invite=<token>`), on this server's address. */
export function inviteLink(token: string): string {
  return `${window.location.origin}/register?invite=${encodeURIComponent(token)}`;
}

function Mode({ onForbidden }: { onForbidden: () => void }) {
  const g = ad.signup;
  const settings = useAdminSettings();
  const save = useSetRegistrationMode();
  useEffect(() => {
    if (isForbidden(settings.error)) onForbidden();
  }, [settings.error, onForbidden]);
  if (settings.isPending) return <Loading />;
  if (settings.isError) return isForbidden(settings.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  const { mode, closedSupported } = registrationMode(settings.data.settings);
  const shown = save.isPending && save.variables ? save.variables : mode;
  const options = (['open', 'invite', 'closed'] as const)
    .filter((m) => closedSupported || m !== 'closed')
    .map((m) => ({ value: m, label: g.modes[m] }));
  return (
    <>
      <Row label={g.mode} hint={g.modeHint}>
        <Segmented<RegistrationMode>
          legend={g.mode}
          value={shown}
          options={options}
          onChange={(m) => save.mutate(m)}
        />
      </Row>
      {!closedSupported && <Note>{g.closedUnavailable}</Note>}
      <p role="status" className={s.notice}>
        {save.isSuccess ? g.saved : ''}
      </p>
      {save.error && <ErrorText>{errorText(save.error)}</ErrorText>}
    </>
  );
}

function InviteItem({
  invite,
  pending,
  onCopied,
  onRevoke,
}: {
  invite: InviteRow;
  pending: boolean;
  onCopied: (ok: boolean) => void;
  onRevoke: () => void;
}) {
  const g = ad.signup;
  const hint = pending
    ? g.expires(within(invite.expires_at))
    : invite.used_at
      ? g.usedBy(invite.used_by_username, dayTime(invite.used_at))
      : g.expired(dayTime(invite.expires_at));
  return (
    <li>
      <Row label={invite.email} hint={hint}>
        {pending && (
          <>
            <TextButton onPress={async () => onCopied(await copy(inviteLink(invite.token)))}>
              {g.copy}
            </TextButton>
            <RowMenu
              label={k.more(invite.email)}
              actions={[{ id: 'revoke', label: g.revoke, danger: true, onAction: onRevoke }]}
            />
          </>
        )}
      </Row>
    </li>
  );
}

function Invites() {
  const g = ad.signup;
  const invites = useInvites();
  const remove = useDeleteInvite();
  const settings = useAdminSettings();
  const [inviting, setInviting] = useState(false);
  const [revoking, setRevoking] = useState<InviteRow | null>(null);
  const [notice, setNotice] = useState('');
  const now = Date.now();
  const rows = invites.data?.invites ?? [];
  const pending = rows.filter((i) => !i.used_at && Date.parse(i.expires_at) > now);
  const past = rows.filter((i) => !pending.includes(i));
  const closed = settings.data && registrationMode(settings.data.settings).mode === 'closed';
  const c = ad.signup.revokeConfirm(revoking?.email ?? '');
  return (
    <>
      <Group
        title={g.invitesTitle}
        info={g.invitesHint}
        action={<TextButton onPress={() => setInviting(true)}>{g.newInvite}</TextButton>}
        wide
      >
        {closed && <Note>{g.closedNote}</Note>}
        <p role="status" className={s.notice}>
          {notice}
        </p>
        {invites.isPending ? (
          <Loading />
        ) : invites.isError ? (
          isForbidden(invites.error) ? null : (
            <ErrorText>{k.loadError}</ErrorText>
          )
        ) : (
          <>
            <h3 className={s.sub}>{g.pending}</h3>
            {pending.length === 0 ? (
              <Empty>{g.noPending}</Empty>
            ) : (
              <List label={g.pending}>
                {pending.map((i) => (
                  <InviteItem
                    key={i.id}
                    invite={i}
                    pending
                    onCopied={(ok) => setNotice(ok ? g.copied : inviteLink(i.token))}
                    onRevoke={() => setRevoking(i)}
                  />
                ))}
              </List>
            )}
            {past.length > 0 && (
              <>
                <h3 className={s.sub}>{g.history}</h3>
                <List label={g.history}>
                  {past.map((i) => (
                    <InviteItem
                      key={i.id}
                      invite={i}
                      pending={false}
                      onCopied={() => {}}
                      onRevoke={() => {}}
                    />
                  ))}
                </List>
              </>
            )}
          </>
        )}
      </Group>
      <InviteDialog open={inviting} onClose={() => setInviting(false)} />
      <ConfirmDialog
        open={!!revoking}
        title={c.title}
        body={c.body}
        confirmLabel={c.action}
        pending={remove.isPending}
        error={remove.error ? errorText(remove.error) : null}
        onCancel={() => {
          remove.reset();
          setRevoking(null);
        }}
        onConfirm={() => revoking && remove.mutate(revoking.id, { onSuccess: () => setRevoking(null) })}
      />
    </>
  );
}

export function SignupSection({ onForbidden }: { onForbidden: () => void }) {
  return (
    <Grid>
      <Group title={ad.signup.modeTitle} wide>
        <Mode onForbidden={onForbidden} />
      </Group>
      <Invites />
    </Grid>
  );
}
