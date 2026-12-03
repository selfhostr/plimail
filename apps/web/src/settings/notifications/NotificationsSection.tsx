import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { HideContent } from '../../pwa/HideContent.tsx';
import { Toggle } from '../Controls.tsx';
import {
  Empty,
  ErrorText,
  Grid,
  Group,
  List,
  Loading,
  Note,
  PrimaryButton,
  Row,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { pushEnv } from './pushEnv.ts';
import { n } from './strings.ts';

type Browser =
  | { kind: 'loading' }
  | { kind: 'unsupported' }
  | { kind: 'denied' }
  | { kind: 'ask' }
  | { kind: 'off' }
  | { kind: 'on'; endpoint: string };

async function readBrowser(): Promise<Browser> {
  const env = pushEnv();
  if (!env.supported()) return { kind: 'unsupported' };
  const perm = env.permission();
  if (perm === 'denied') return { kind: 'denied' };
  if (perm === 'default') return { kind: 'ask' };
  const sub = await env.current();
  return sub ? { kind: 'on', endpoint: sub.endpoint } : { kind: 'off' };
}

function BrowserPush() {
  const [state, setState] = useState<Browser>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await readBrowser());
    } catch {
      setState({ kind: 'off' });
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = useMutation({
    mutationFn: async () => {
      const env = pushEnv();
      const perm = await env.requestPermission();
      if (perm !== 'granted') return;
      const { publicKey } = await api.call(route('auth.pushVapidKey'), {});
      const sub = await env.subscribe(publicKey);
      await api.call(route('auth.pushSubscribe'), { body: { endpoint: sub.endpoint, keys: sub.keys } });
    },
    onMutate: () => setError(null),
    onError: (e) =>
      setError(e instanceof Error && 'status' in e && e.status === 503 ? n.notConfigured : n.enableError),
    onSettled: refresh,
  });

  const disable = useMutation({
    mutationFn: async (endpoint: string) => {
      await pushEnv().unsubscribe();
      await api.call(route('auth.pushUnsubscribe'), { body: { endpoint } });
    },
    onMutate: () => setError(null),
    onError: () => setError(n.disableError),
    onSettled: refresh,
  });

  const tone = state.kind === 'on' ? 'ok' : state.kind === 'denied' ? 'warn' : 'muted';
  const word = state.kind === 'loading' ? k.loading : n.states[state.kind];

  return (
    <Group title={n.browserTitle} hint={n.browserHint}>
      <Row label={n.pushLabel} hint={n.pushHint}>
        <Status tone={tone}>{word}</Status>
        {(state.kind === 'ask' || state.kind === 'off') && (
          <PrimaryButton onPress={() => enable.mutate()} isDisabled={enable.isPending}>
            {enable.isPending ? k.pending : n.enable}
          </PrimaryButton>
        )}
        {state.kind === 'on' && (
          <TextButton onPress={() => disable.mutate(state.endpoint)} isDisabled={disable.isPending}>
            {disable.isPending ? k.pending : n.disable}
          </TextButton>
        )}
      </Row>
      {state.kind === 'denied' && <Note>{n.deniedHelp}</Note>}
      {state.kind === 'unsupported' && <Note>{n.unsupported}</Note>}
      {error && <ErrorText>{error}</ErrorText>}
    </Group>
  );
}

function PerAccount() {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: ['accounts.list'],
    queryFn: ({ signal }) => api.call(route('accounts.list'), {}, { signal }),
  });
  const mute = useMutation({
    mutationFn: (v: { id: string; muted: boolean }) =>
      api.call(route('accounts.update'), { params: { id: v.id }, body: { notifications_muted: v.muted } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }),
  });

  return (
    <Group title={n.accountsTitle} hint={n.accountsHint}>
      {accounts.isPending && <Loading />}
      {accounts.isError && <ErrorText>{k.loadError}</ErrorText>}
      {accounts.data && accounts.data.length === 0 && <Empty>{n.accountsEmpty}</Empty>}
      {accounts.data && accounts.data.length > 0 && (
        <List label={n.accountsLabel}>
          {accounts.data.map((a) => (
            <li key={a.id}>
              <Row label={a.name} hint={a.email_address}>
                <Toggle
                  aria-label={n.muted(a.name)}
                  checked={!a.notifications_muted}
                  onChange={(on) => mute.mutate({ id: a.id, muted: !on })}
                />
              </Row>
            </li>
          ))}
        </List>
      )}
      {mute.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

/** Réglages > Notifications. */
export function NotificationsSection() {
  return (
    <Grid>
      <BrowserPush />
      <HideContent />
      <PerAccount />
    </Grid>
  );
}
