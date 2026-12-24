// Scheduled sends (`mailSend.listScheduled`): what will leave, when, and what went wrong. Each one can be
// sent now (with the server's undo window) or cancelled (restorable for ten minutes).
import { ApiError, type CallResult, NetworkError, type RouteById, route } from '@plimail/client';
import { Button, EmptyState, Skeleton } from '@plimail/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useAccounts } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { ConfirmDialog } from './Dialogs.tsx';
import { IconScheduled } from './icons.tsx';
import { notify } from './Notices.tsx';
import s from './Scheduled.module.css';
import { snoozeWhen } from './snooze.tsx';
import { offerUndo, useUndoKeys } from './undo.ts';

type Scheduled = CallResult<RouteById<'mailSend.listScheduled'>>['messages'][number];

const KEY = ['mailSend.listScheduled'];

function errorText(err: unknown): string {
  if (err instanceof NetworkError) return t.messages.errors.network;
  if (err instanceof ApiError && err.status === 409) return t.scheduled.errors.state;
  if (err instanceof ApiError && err.status === 503) return t.scheduled.errors.smtpOff;
  if (err instanceof ApiError && err.status === 404) return t.scheduled.errors.gone;
  return t.scheduled.errors.generic;
}

function statusText(m: Scheduled): string | null {
  const st = t.scheduled.status;
  switch (m.status) {
    case 'scheduled':
      return m.sendingNow ? st.sendingNow : null;
    case 'cancelled':
      return st.cancelled;
    case 'sent':
      return m.sentAt ? st.sentAt(snoozeWhen(new Date(m.sentAt))) : st.sent;
    case 'paused':
      if (m.pauseReason === 'restored') return st.restored;
      return m.pauseReason === 'needs_reauth' ? st.reauth : st.paused;
    case 'failed':
      return m.failureDetail ? `${st.failed} ${m.failureDetail}` : st.failed;
    case 'uncertain':
      return st.uncertain;
    case 'sending':
      return st.sending;
    case 'editing':
      return st.editing;
  }
}

export function ScheduledScreen() {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const list = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api.call(route('mailSend.listScheduled'), {}, { signal }),
  });
  const [confirm, setConfirm] = useState<Scheduled | null>(null);
  useUndoKeys();
  const now = new Date();
  const sc = t.scheduled;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
  };

  const sendNow = async (m: Scheduled, confirmed = false) => {
    try {
      const res = await api.call(route('mailSend.sendScheduledNow'), {
        params: { id: m.id },
        body: confirmed ? { confirm: true } : {},
      });
      refresh();
      // The server waits 10 s before sending: that is the undo window.
      offerUndo(sc.done.sending, () => {
        void api
          .call(route('mailSend.undoScheduledSendNow'), {
            params: { id: m.id },
            body: { undoToken: res.undoToken },
          })
          .then(refresh, (err) => notify(errorText(err)));
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code?.startsWith('confirm_')) setConfirm(m);
      else notify(errorText(err));
    }
  };

  const cancel = async (m: Scheduled) => {
    try {
      await api.call(route('mailSend.cancelScheduled'), { params: { id: m.id } });
      refresh();
      offerUndo(sc.done.cancelled, () => void restore(m));
    } catch (err) {
      notify(errorText(err));
    }
  };

  const restore = async (m: Scheduled) => {
    try {
      await api.call(route('mailSend.restoreScheduled'), { params: { id: m.id } });
      refresh();
    } catch (err) {
      notify(errorText(err));
    }
  };

  const accountName = (id: string) => accounts.data?.find((a) => a.id === id)?.name;

  return (
    <div className={s.screen}>
      <header className={s.head}>
        <h1 className={s.title}>{sc.title}</h1>
      </header>
      {list.isPending ? (
        <div role="status" aria-label={t.loading} className={s.list}>
          {[0, 1, 2].map((i) => (
            <div key={i} className={s.row}>
              <Skeleton width={i % 2 ? 220 : 280} />
              <Skeleton width={120} />
            </div>
          ))}
        </div>
      ) : list.isError ? (
        <div className={s.state}>
          <p role="alert" className={s.error}>
            {sc.loadError}
          </p>
          <Button onPress={() => void list.refetch()}>{t.retry}</Button>
        </div>
      ) : list.data.messages.length === 0 ? (
        <div className={s.state}>
          <EmptyState level={2} icon={<IconScheduled />} title={sc.empty} description={sc.emptyHint} />
        </div>
      ) : (
        <ul className={s.list} aria-label={sc.title}>
          {list.data.messages.map((m) => {
            const status = statusText(m);
            const to = m.summary?.to.join(', ') ?? '';
            const subject = m.summary?.subject.trim() || t.messages.noSubject;
            const live = m.status !== 'sent' && m.status !== 'cancelled' && m.status !== 'sending';
            const restorable = m.status === 'cancelled' && !!m.restoreUntil && new Date(m.restoreUntil) > now;
            return (
              <li key={m.id} className={s.row} data-status={m.status}>
                <div className={s.text}>
                  <span className={s.to}>
                    {to ? `${t.messages.to} ${to}` : sc.noRecipient}
                    {accountName(m.accountId) ? (
                      <span className={s.account}> · {accountName(m.accountId)}</span>
                    ) : null}
                  </span>
                  <span className={s.subject}>{m.summary ? subject : sc.sentContentGone}</span>
                  {status ? (
                    <span
                      className={s.status}
                      data-tone={m.status === 'failed' || m.status === 'uncertain' ? 'warn' : undefined}
                    >
                      {status}
                    </span>
                  ) : null}
                </div>
                <time className={s.when} dateTime={m.sendAt}>
                  {snoozeWhen(new Date(m.sendAt))}
                </time>
                <div className={s.actions}>
                  {live ? (
                    <>
                      <Button onPress={() => void sendNow(m)} aria-label={sc.sendNowFor(subject)}>
                        {sc.sendNow}
                      </Button>
                      <Button onPress={() => void cancel(m)} aria-label={sc.cancelFor(subject)}>
                        {sc.cancel}
                      </Button>
                    </>
                  ) : restorable ? (
                    <Button onPress={() => void restore(m)} aria-label={sc.restoreFor(subject)}>
                      {sc.restore}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={sc.confirmTitle}
        body={sc.confirmBody}
        confirm={sc.sendNow}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const m = confirm;
          setConfirm(null);
          if (m) void sendNow(m, true);
        }}
      />
    </div>
  );
}
