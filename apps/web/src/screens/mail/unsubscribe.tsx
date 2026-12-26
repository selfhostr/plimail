// « Se désinscrire » of an open mail: the request, what is known of it afterwards, and the ways to finish it by hand.
// Done only when the sender's server accepted the one-click request, or when the person says so.
import { ApiError, route } from '@plimail/client';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { Button } from 'react-aria-components';
import { type ReceivedMail, replyIdentity } from '../../accounts/reply.ts';
import { accountsQuery, api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { parseMailto, textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import { type Detail, keys } from './cache.ts';
import { notify } from './Notices.tsx';
import { requireNetwork } from './queries.ts';
import s from './ReadingPane.module.css';

const refresh = (qc: QueryClient, id: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: keys.message(id) }),
    qc.invalidateQueries({ queryKey: keys.threads }),
    qc.invalidateQueries({ queryKey: ['mail.newsletters'] }),
  ]);

/** The mail an unsubscription is asked about, with what tells which address received it. */
export type Unsubscribed = ReceivedMail & { id: string };

/**
 * Écrire on the sender's address, with its subject and text: copies and anything else of the link are left out. It
 * leaves from the address that receives the mail, whatever mailbox is on screen.
 */
function prepareMail(mailto: string, from: string | undefined): boolean {
  const fields = parseMailto(mailto);
  const to = fields?.to.slice(0, 1) ?? [];
  if (!fields || to.length === 0) return false;
  openCompose({
    mode: 'new',
    prefill: {
      ...(from ? { from } : {}),
      to,
      subject: fields.subject,
      text: fields.body,
      html: textToParagraphs(fields.body),
    },
  });
  return true;
}

/** `manual`: no one-click request, the sender's page or a prepared mail. False when nothing could be done. */
export async function unsubscribe(qc: QueryClient, mail: Unsubscribed, manual = false): Promise<boolean> {
  const u = t.unsubscribe;
  const { id } = mail;
  try {
    const res = await api.call(route('mail.unsubscribe'), {
      params: { id },
      query: manual ? { manual: '1' } : {},
    });
    if (res.type === 'one-click') notify(u.oneClick, 'info');
    // Said first, nothing opened: the band of the mail offers the other way.
    else if (res.oneClickFailed) notify(u.failed);
    else if (res.url) {
      window.open(res.url, '_blank', 'noopener,noreferrer');
      notify(u.opened, 'info');
    } else if (
      res.mailto &&
      prepareMail(res.mailto, replyIdentity(mail, await qc.ensureQueryData(accountsQuery())))
    ) {
      notify(u.mailReady, 'info');
    } else {
      notify(u.none);
      return false;
    }
    await refresh(qc, id);
    return true;
  } catch (err) {
    notify(err instanceof ApiError && err.status === 400 ? u.none : u.error);
    return false;
  }
}

export async function markDone(qc: QueryClient, id: string) {
  try {
    await api.call(route('mail.unsubscribeDone'), { params: { id } });
    await refresh(qc, id);
  } catch {
    notify(t.unsubscribe.doneError);
  }
}

/** A mail as `unsubscribe` takes it: the addresses it was delivered to count as recipients. */
export const received = (detail: Detail): Unsubscribed => ({
  id: detail.id,
  account_id: detail.account_id,
  to_addresses: [
    ...(detail.to_addresses ?? []),
    ...(detail.delivery_addresses ?? []).map((email) => ({ email })),
  ],
  cc_addresses: detail.cc_addresses,
});

/** Shown while an unsubscription was started and is not known to be done. */
export function UnsubscribeBand({ detail }: { detail: Detail }) {
  const qc = useQueryClient();
  const u = t.unsubscribe;
  const state = detail.unsubscribe_state;
  if (!detail.list_unsubscribe || !state || state === 'done') return null;
  const again = state === 'page' ? u.openAgain : state === 'mail' ? u.writeAgain : u.byHand;
  return (
    <section className={s.images} aria-label={u.region}>
      <span className={s.imagesText}>{u.state[state]}</span>
      <span className={s.imagesActions}>
        <Button
          className={s.imagesAction}
          onPress={() => requireNetwork() && void unsubscribe(qc, received(detail), true)}
        >
          {again}
        </Button>
        <Button className={s.imagesAction} onPress={() => requireNetwork() && void markDone(qc, detail.id)}>
          {u.confirmDone}
        </Button>
      </span>
    </section>
  );
}
