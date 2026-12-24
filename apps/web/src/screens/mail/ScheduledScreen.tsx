// Scheduled sends (`mailSend.listScheduled`): what will leave, when, and what went wrong. Each one can be
// sent now (with the server's undo window) or cancelled (restorable for ten minutes); a paused one can also leave at
// its date, or at another one when that is past.
import {
  ApiError,
  type CallResult,
  isSwitchedOff,
  NetworkError,
  type RouteById,
  route,
} from '@plimail/client';
import { Button, EmptyState, Skeleton } from '@plimail/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Heading, Input, Label, TextField } from 'react-aria-components';
import { api, useAccounts } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { inOneHour, localInput } from '../compose/Schedule.tsx';
import { ConfirmDialog, Frame } from './Dialogs.tsx';
import { IconScheduled } from './icons.tsx';
import d from './MailScreen.module.css';
import { notify } from './Notices.tsx';
import s from './Scheduled.module.css';
import { snoozeWhen } from './snooze.tsx';
import { offerUndo, useUndoKeys } from './undo.ts';

type Scheduled = CallResult<RouteById<'mailSend.listScheduled'>>['messages'][number];

const KEY = ['mailSend.listScheduled'];

function errorText(err: unknown): string {
  if (err instanceof NetworkError) return t.messages.errors.network;
  if (err instanceof ApiError && err.status === 400) return t.scheduled.errors.date;
  if (err instanceof ApiError && err.status === 409) return t.scheduled.errors.state;
  if (isSwitchedOff(err)) return t.scheduled.errors.smtpOff;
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

/** Paused, and nothing to repair first: it can be given a date again. */
const canSchedule = (m: Scheduled) =>
  m.status === 'paused' && m.pauseReason !== 'needs_reauth' && m.pauseReason !== 'account_disabled';

/** The server refuses a date closer than a minute. */
const isAhead = (date: Date) => date.getTime() > Date.now() + 60_000;

/** Asks for a new date, an hour from now to begin with. Mounted at each opening. */
function DateDialog({ onSubmit, onCancel }: { onSubmit: (at: Date) => void; onCancel: () => void }) {
  const sc = t.scheduled;
  const [value, setValue] = useState(() => localInput(inOneHour(new Date())));
  const at = new Date(value);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (isAhead(at)) onSubmit(at);
  };
  return (
    <Frame open onCancel={onCancel} role="dialog">
      <form className={d.dialog} style={{ padding: 0 }} onSubmit={submit}>
        <Heading slot="title" className={d.dialogTitle}>
          {sc.pickDate}
        </Heading>
        <TextField className={d.field} value={value} onChange={setValue} autoFocus>
          <Label className={d.fieldLabel}>{sc.dateLabel}</Label>
          <Input type="datetime-local" className={d.input} />
        </TextField>
        <div className={d.dialogActions}>
          <Button onPress={onCancel}>{t.messages.cancel}</Button>
          <Button variant="primary" type="submit" isDisabled={!isAhead(at)}>
            {sc.schedule}
          </Button>
        </div>
      </form>
    </Frame>
  );
}

export function ScheduledScreen() {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const list = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api.call(route('mailSend.listScheduled'), {}, { signal }),
  });
  /** What waits for a yes: to send now, or at a date (`at`). */
  const [confirm, setConfirm] = useState<{ m: Scheduled; at?: Date } | null>(null);
  const [picking, setPicking] = useState<Scheduled | null>(null);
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
      if (err instanceof ApiError && err.status === 409 && err.code?.startsWith('confirm_'))
        setConfirm({ m });
      else notify(errorText(err));
    }
  };

  const schedule = async (m: Scheduled, at: Date, confirmed = false) => {
    try {
      await api.call(route('mailSend.rescheduleScheduled'), {
        params: { id: m.id },
        body: {
          sendAt: at.toISOString(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(confirmed ? { confirm: true } : {}),
        },
      });
      refresh();
      notify(sc.done.scheduled);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code?.startsWith('confirm_'))
        setConfirm({ m, at });
      else notify(errorText(err));
    }
  };

  /** The page may have been open for hours: whether its date is past is seen as the button is pressed. */
  const keepDate = (m: Scheduled) => {
    const at = new Date(m.sendAt);
    if (isAhead(at)) void schedule(m, at);
    else setPicking(m);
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
                      {canSchedule(m) ? (
                        <Button
                          onPress={() => keepDate(m)}
                          aria-label={
                            isAhead(new Date(m.sendAt)) ? sc.keepDateFor(subject) : sc.pickDateFor(subject)
                          }
                        >
                          {isAhead(new Date(m.sendAt)) ? sc.keepDate : sc.pickDate}
                        </Button>
                      ) : null}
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
        title={confirm?.at ? sc.confirmDateTitle : sc.confirmTitle}
        body={confirm?.at ? sc.confirmDateBody : sc.confirmBody}
        confirm={confirm?.at ? sc.schedule : sc.sendNow}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          if (confirm?.at) void schedule(confirm.m, confirm.at, true);
          else if (confirm) void sendNow(confirm.m, true);
        }}
      />
      {picking ? (
        <DateDialog
          onCancel={() => setPicking(null)}
          onSubmit={(at) => {
            setPicking(null);
            void schedule(picking, at);
          }}
        />
      ) : null}
    </div>
  );
}
