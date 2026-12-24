import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { api } from '../../app/api.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  List,
  Loading,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import { statusOf } from './errors.ts';
import css from './Security.module.css';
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
    mutationFn: () => api.call(route('auth.revokeSession'), { params: { id: session.id } }),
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
  // API tokens are not signed out with the devices: said to who has some.
  const tokens = useQuery({
    queryKey: ['apiTokens.list'],
    queryFn: ({ signal }) => api.call(route('apiTokens.list'), {}, { signal }),
    retry: false,
  });
  const keepsTokens = tokens.data?.enabled === true && tokens.data.tokens.some((x) => !x.expired);
  const revoke = useMutation({
    mutationFn: () => api.call(route('auth.revokeOtherSessions')),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth.sessions'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={t.revokeOthersTitle}
      body={keepsTokens ? `${t.revokeOthersBody} ${t.revokeOthersTokens}` : t.revokeOthersBody}
      confirmLabel={t.revokeOthers}
      pending={revoke.isPending}
      error={revoke.isError ? t.error : null}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    />
  );
}

const SHOWN = 3;

/** The browsers signed in, this one first; past a few, the others on demand. `children`: the other devices. */
export function SessionRows({ children }: { children?: ReactNode }) {
  const [all, setAll] = useState(false);
  const list = useQuery({
    queryKey: ['auth.sessions'],
    queryFn: ({ signal }) => api.call(route('auth.sessions'), {}, { signal }),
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
    <>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : sessions.length === 0 ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <List label={t.listLabel}>
          {(all ? sessions : sessions.slice(0, SHOWN)).map((s) => (
            <li key={s.id}>
              <Row
                label={name(s)}
                hint={[s.ip, t.lastSeen(ago(s.lastSeenAt) ?? '')].filter(Boolean).join(' · ')}
              >
                {s.current ? (
                  <Status tone="ok" text>
                    {t.current}
                  </Status>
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
      {children}
      {(hasOthers || sessions.length > SHOWN) && (
        <div className={css.actions}>
          {!all && sessions.length > SHOWN && (
            <TextButton onPress={() => setAll(true)}>{t.showAll(sessions.length)}</TextButton>
          )}
          {hasOthers && (
            <TextButton danger onPress={() => setDialog({ kind: 'others' })}>
              {t.revokeOthers}
            </TextButton>
          )}
        </div>
      )}
      {dialog?.kind === 'one' && <RevokeDialog session={dialog.session} onClose={close} />}
      {dialog?.kind === 'others' && <RevokeOthersDialog onClose={close} />}
    </>
  );
}
