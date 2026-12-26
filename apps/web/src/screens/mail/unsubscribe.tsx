// « Se désinscrire » of an open mail: the request, what is known of it afterwards, and the ways to finish it by hand.
// Done only when the sender's server accepted the one-click request, or when the person says so.
import { ApiError, route } from '@plimail/client';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { Button } from 'react-aria-components';
import { api } from '../../app/api.ts';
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
  ]);

/** Écrire on the sender's address, with its subject and text: copies and anything else of the link are left out. */
function prepareMail(mailto: string): boolean {
  const fields = parseMailto(mailto);
  const to = fields?.to.slice(0, 1) ?? [];
  if (!fields || to.length === 0) return false;
  openCompose({
    mode: 'new',
    prefill: { to, subject: fields.subject, text: fields.body, html: textToParagraphs(fields.body) },
  });
  return true;
}

/** `manual`: no one-click request, the sender's page or a prepared mail. */
export async function unsubscribe(qc: QueryClient, id: string, manual = false) {
  const u = t.unsubscribe;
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
    } else if (res.mailto && prepareMail(res.mailto)) notify(u.mailReady, 'info');
    else notify(u.none);
    await refresh(qc, id);
  } catch (err) {
    notify(err instanceof ApiError && err.status === 400 ? u.none : u.error);
  }
}

async function done(qc: QueryClient, id: string) {
  try {
    await api.call(route('mail.unsubscribeDone'), { params: { id } });
    await refresh(qc, id);
  } catch {
    notify(t.unsubscribe.doneError);
  }
}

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
          onPress={() => requireNetwork() && void unsubscribe(qc, detail.id, true)}
        >
          {again}
        </Button>
        <Button className={s.imagesAction} onPress={() => requireNetwork() && void done(qc, detail.id)}>
          {u.confirmDone}
        </Button>
      </span>
    </section>
  );
}
