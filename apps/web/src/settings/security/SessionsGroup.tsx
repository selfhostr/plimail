import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Group,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import { isMissing, statusOf } from './errors.ts';
import { revokeOthersRoute, revokeSessionRoute, sessionsRoute } from './proposedRoutes.ts';
import { sec } from './strings.ts';
import { describeAgent } from './userAgent.ts';

const t = sec.sessions;

type SessionItem = {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
};

const name = (s: SessionItem) => describeAgent(s.userAgent) ?? t.unknownDevice;

function RevokeDialog({ session, onClose }: { session: SessionItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.call(revokeSessionRoute, { params: { id: session.id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth.sessions'] });
      onClose();
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: ['auth.sessions'] }),
  });
  const status = statusOf(revoke.error);
  return (
    <ConfirmDialog
      open
      title={t.revokeTitle(name(session))}
      body={t.revokeBody}
      confirmLabel={t.revoke}
      pending={revoke.isPending}
      error={!revoke.isError ? null : status === 404 ? t.gone : status === 400 ? t.isCurrent : t.error}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    />
  );
}

function RevokeOthersDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.call(revokeOthersRoute),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth.sessions'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={t.revokeOthersTitle}
      body={t.revokeOthersBody}
      confirmLabel={t.revokeOthers}
      pending={revoke.isPending}
      error={!revoke.isError ? null : isMissing(revoke.error) ? k.unavailable : t.error}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    />
  );
}

export function SessionsGroup() {
  const list = useQuery({
    queryKey: ['auth.sessions'],
    queryFn: ({ signal }) => api.call(sessionsRoute, {}, { signal }),
    retry: false,
  });
  const [dialog, setDialog] = useState<{ kind: 'one'; session: SessionItem } | { kind: 'others' } | null>(
    null,
  );
  const close = () => setDialog(null);
  const sessions = list.data
    ? [...list.data.sessions].sort((a, b) => Number(b.current) - Number(a.current))
    : [];
  const hasOthers = sessions.some((s) => !s.current);
  return (
    <Group
      title={t.title}
      hint={t.hint}
      wide
      action={
        list.data && (
          <TextButton danger isDisabled={!hasOthers} onPress={() => setDialog({ kind: 'others' })}>
            {t.revokeOthers}
          </TextButton>
        )
      }
    >
      {list.isPending ? (
        <Loading />
      ) : isMissing(list.error) ? (
        <Note>{k.unavailable}</Note>
      ) : list.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : sessions.length === 0 ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <List label={t.listLabel}>
          {sessions.map((s) => (
            <li key={s.id}>
              <Row
                label={name(s)}
                hint={[s.ip, t.lastSeen(ago(s.lastSeenAt) ?? '')].filter(Boolean).join(' · ')}
              >
                {s.current ? (
                  <Status tone="ok">{t.current}</Status>
                ) : (
                  <RowMenu
                    label={k.more(name(s))}
                    actions={[
                      {
                        id: 'revoke',
                        label: t.revoke,
                        danger: true,
                        onAction: () => setDialog({ kind: 'one', session: s }),
                      },
                    ]}
                  />
                )}
              </Row>
            </li>
          ))}
        </List>
      )}
      {dialog?.kind === 'one' && <RevokeDialog session={dialog.session} onClose={close} />}
      {dialog?.kind === 'others' && <RevokeOthersDialog onClose={close} />}
    </Group>
  );
}
