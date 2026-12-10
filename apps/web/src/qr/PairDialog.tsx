// Flow A: a QR code that a phone scans, then the approval of that phone (specs/api/auth.md#qr-sign-in).
// The code lasts 60 s and renews by itself a few times; the server pushes `qr_pairing` on /ws (which
// refreshes the status query), and the long-poll of `auth.qrPairStatus` is the fallback.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { api } from '../app/api.ts';
import { locale } from '../i18n/core.ts';
import { InfoTip } from '../settings/kit/InfoTip.tsx';
import { kit, PrimaryButton, TextButton } from '../settings/kit/Kit.tsx';
import { createError } from './errors.ts';
import s from './Qr.module.css';
import { QrCode, useSecondsLeft } from './QrCode.tsx';
import { qr } from './strings.ts';

const t = qr.pair;
/** Codes made without a click: the server allows 10 a quarter hour, so a forgotten dialog stops here. */
const MAX_RENEWALS = 4;

export type Created = { id: string; qrPayload: string; expiresIn: number };
type Held = Created & { deadline: number };
const hold = (c: Created): Held => ({ ...c, deadline: Date.now() + c.expiresIn * 1000 });

type Pairing = {
  status: 'waiting' | 'claimed' | 'approved' | 'completed' | 'denied' | 'expired';
  reason: 'denied' | 'contested' | 'too_many_attempts' | 'replaced' | 'signed_out' | null;
  device: {
    name: string;
    platform: 'android' | 'ios' | 'other';
    claimedAt: string;
    requester: {
      ip: string | null;
      location: { city: string | null; country: string | null } | null;
      sameNetwork: boolean;
    };
  } | null;
};

const deniedText = (reason: Pairing['reason']) =>
  reason === 'contested'
    ? t.contested
    : reason === 'too_many_attempts'
      ? t.tooMany
      : reason === 'replaced'
        ? t.replaced
        : reason === 'signed_out'
          ? t.signedOut
          : t.denied;

function place(loc: { city: string | null; country: string | null } | null): string {
  const parts = [loc?.city, loc?.country].filter(Boolean);
  return parts.length ? parts.join(', ') : t.unknown;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

function useLongPoll(id: string, enabled: boolean) {
  const last = useRef<{ id: string; status: string } | null>(null);
  return useQuery({
    queryKey: ['auth.qrPairStatus', { id }],
    queryFn: async ({ signal }) => {
      const after = last.current?.id === id ? last.current.status : undefined;
      const r = (await api.call(
        route('auth.qrPairStatus'),
        { params: { id }, query: { wait: '20', ...(after ? { after } : {}) } },
        { signal },
      )) as Pairing;
      last.current = { id, status: r.status };
      return r;
    },
    enabled,
    retry: false,
    refetchInterval: (q) => (q.state.data && isEnd(q.state.data.status) ? false : 1000),
  });
}

const isEnd = (status: Pairing['status']) =>
  status === 'completed' || status === 'denied' || status === 'expired';

export function PairDialog({ initial, onClose }: { initial: Created; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState<Held>(() => hold(initial));
  const [renewals, setRenewals] = useState(0);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const claimed = useRef(false);

  const poll = useLongPoll(current.id, !stale);
  const missing = poll.isError; // the server forgot the pairing: it is over
  const pairing = poll.data;
  const status: Pairing['status'] = stale || missing || error ? 'expired' : (pairing?.status ?? 'waiting');
  if (status === 'claimed' || status === 'approved' || status === 'completed') claimed.current = true;

  const left = useSecondsLeft(status === 'waiting' ? current.deadline : null);

  const create = useMutation({
    mutationFn: () => api.call(route('auth.qrPairCreate')),
    onSuccess: (c) => {
      claimed.current = false;
      setStale(false);
      setError(null);
      setCurrent(hold(c));
    },
    onError: (err) => setError(createError(err)),
  });

  // The code ran out unseen: a new one, a few times, then a button.
  const ended = status === 'waiting' ? left === 0 : status === 'expired' && !claimed.current;
  useEffect(() => {
    if (!ended || create.isPending || error) return;
    if (renewals < MAX_RENEWALS) {
      setRenewals((n) => n + 1);
      create.mutate();
    } else {
      setStale(true);
    }
  }, [ended, renewals, create.isPending, create.mutate, error]);

  const decide = useMutation({
    mutationFn: (verb: 'approve' | 'deny') =>
      api.call(route(verb === 'approve' ? 'auth.qrPairApprove' : 'auth.qrPairDeny'), {
        params: { id: current.id },
      }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['auth.qrPairStatus', { id: current.id }] }),
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: ['auth.qrPairStatus', { id: current.id }] }),
  });

  useEffect(() => {
    if (status === 'completed') {
      void queryClient.invalidateQueries({ queryKey: ['auth.listDevices'] });
      void queryClient.invalidateQueries({ queryKey: ['auth.sessions'] });
    }
  }, [status, queryClient]);

  const close = () => {
    // A code still open is cancelled, so nothing is left to approve once the dialog is gone.
    if (status === 'waiting' || status === 'claimed' || status === 'approved') {
      void api.call(route('auth.qrPairDeny'), { params: { id: current.id } }).catch(() => undefined);
    }
    queryClient.removeQueries({ queryKey: ['auth.qrPairStatus'] });
    onClose();
  };

  const device = pairing?.device;
  let title: string = t.title;
  let body: React.ReactNode;
  let actions: React.ReactNode = <TextButton onPress={close}>{qr.cancel}</TextButton>;

  if (status === 'claimed' && device) {
    title = t.approveTitle(device.name);
    body = (
      <>
        <dl className={s.facts}>
          <dt>{t.device}</dt>
          <dd>{t.platform[device.platform]}</dd>
          <dt>{t.address}</dt>
          <dd>{device.requester.ip ?? t.unknown}</dd>
          <dt>{t.place}</dt>
          <dd>{place(device.requester.location)}</dd>
          <dt>{t.time}</dt>
          <dd>{clock(device.claimedAt)}</dd>
        </dl>
        {!device.requester.sameNetwork && <p className={s.note}>{t.otherNetwork}</p>}
        <p className={s.text}>{t.approveWarning}</p>
        {decide.isError && (
          <p role="alert" className={kit.error}>
            {t.approveError}
          </p>
        )}
      </>
    );
    actions = (
      <>
        <TextButton danger isDisabled={decide.isPending} onPress={() => decide.mutate('deny')}>
          {t.deny}
        </TextButton>
        <PrimaryButton isDisabled={decide.isPending} onPress={() => decide.mutate('approve')}>
          {t.approve}
        </PrimaryButton>
      </>
    );
  } else if (status === 'claimed' || status === 'approved') {
    body = <p className={s.text}>{t.waitingPhone}</p>;
  } else if (status === 'completed') {
    title = t.connected(device?.name ?? t.platform.other);
    body = <p className={s.text}>{t.connectedHint}</p>;
    actions = <PrimaryButton onPress={close}>{qr.done}</PrimaryButton>;
  } else if (status === 'denied') {
    title = t.deniedTitle;
    body = <p className={s.text}>{deniedText(pairing?.reason ?? null)}</p>;
    actions = (
      <>
        <TextButton onPress={close}>{qr.close}</TextButton>
        <PrimaryButton isDisabled={create.isPending} onPress={() => create.mutate()}>
          {qr.newCode}
        </PrimaryButton>
      </>
    );
  } else if (status === 'expired' && (stale || claimed.current || error)) {
    title = t.expiredTitle;
    body = (
      <>
        <p className={s.text}>{t.expired}</p>
        {error && (
          <p role="alert" className={kit.error}>
            {error}
          </p>
        )}
      </>
    );
    actions = (
      <>
        <TextButton onPress={close}>{qr.close}</TextButton>
        <PrimaryButton
          isDisabled={create.isPending}
          onPress={() => {
            setRenewals(0);
            setError(null);
            create.mutate();
          }}
        >
          {qr.newCode}
        </PrimaryButton>
      </>
    );
  } else {
    body = (
      <div className={s.stage}>
        <QrCode value={current.qrPayload} label={t.qrLabel} />
        <div className={s.count}>
          <span className={s.bar} aria-hidden="true">
            <span style={{ width: `${Math.min(100, (left / current.expiresIn) * 100)}%` }} />
          </span>
          <span>{qr.expiresIn(left)}</span>
        </div>
        <p className={s.text}>{t.scan}</p>
      </div>
    );
  }

  return (
    <ModalOverlay
      className={kit.overlay}
      isOpen
      isDismissable={status !== 'claimed'}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Modal className={kit.modal}>
        <Dialog className={kit.dialog}>
          <Heading slot="title" className={kit.dialogTitle}>
            {title}
            {status === 'waiting' && <InfoTip>{t.info}</InfoTip>}
          </Heading>
          {body}
          <div className={kit.formActions}>
            <span className={kit.spacer} />
            {actions}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
