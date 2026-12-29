// The one offer to file promotions apart: a line above the inbox when at least OFFER_FROM mails of the last 30 days would
// be filed, never a window. Looked for once a session, after the list is drawn and the browser is idle; answered once,
// it is remembered with the preferences (`promotionsOffered`) and never comes back.
import { route } from '@plimail/client';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api } from '../../app/api.ts';
import { PrimaryButton, TextButton } from '../../settings/kit/Kit.tsx';
import { usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';
import { notify } from '../mail/Notices.tsx';
import { refreshMail, refusalText } from './correct.ts';
import s from './Promotions.module.css';
import { RecentDialog } from './RecentDialog.tsx';
import { promotionsQuery } from './state.ts';
import { pm } from './strings.ts';

export const OFFER_FROM = 10;

type Found = { accountIds: string[]; count: number } | null;

let asked = false;
let found: Found = null;
const listeners = new Set<() => void>();

function set(next: Found) {
  found = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** For tests: a new session. */
export function resetOffer() {
  asked = false;
  found = null;
}

const idle = () =>
  new Promise<void>((done) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => done(), { timeout: 10_000 });
    else setTimeout(done, 200);
  });

async function look(qc: QueryClient) {
  if (asked) return;
  asked = true;
  await idle();
  try {
    const state = await qc.fetchQuery(promotionsQuery());
    // Someone who already turned it on, or is trying it, knows about it.
    if (state.accounts.some((a) => a.mode !== 'off')) return;
    const accountIds = state.accounts
      .filter((a) => a.available && !(a.folder && a.total > 0))
      .map((a) => a.accountId);
    let count = 0;
    for (const accountId of accountIds) {
      count += (await api.call(route('promotions.recent'), { params: { accountId } })).count;
    }
    if (count >= OFFER_FROM) set({ accountIds, count });
  } catch (err) {
    // Nothing is offered this time: there is no action of the person that failed.
    console.warn('Promotions offer not looked for', err);
  }
}

export function PromotionsOffer() {
  const qc = useQueryClient();
  const offered = usePreferencesQuery().data?.promotionsOffered;
  const patch = usePatchPreferences();
  const offer = useSyncExternalStore(subscribe, () => found);
  /** The accounts just turned on: their recent mail is asked about. */
  const [turnedOn, setTurnedOn] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setTurnedOn(null), []);
  useEffect(() => {
    if (offered === false || offered === undefined) void look(qc);
  }, [qc, offered]);

  const answer = () => {
    set(null);
    patch.mutate({ promotionsOffered: true });
  };
  const enable = async (accountIds: string[]) => {
    setBusy(true);
    const on: string[] = [];
    for (const accountId of accountIds) {
      try {
        await api.call(route('promotions.setMode'), { params: { accountId }, body: { mode: 'on' } });
        on.push(accountId);
      } catch (err) {
        notify(refusalText(err));
      }
    }
    setBusy(false);
    // Nothing turned on: the line stays, to try again.
    if (on.length === 0) return;
    setTurnedOn(on);
    answer();
    await refreshMail(qc);
  };

  return (
    <>
      {offer && offered !== true ? (
        <section className={s.offer} aria-label={pm.offerRegion}>
          <span className={s.bannerText}>{pm.offer(offer.count)}</span>
          <PrimaryButton isDisabled={busy} onPress={() => void enable(offer.accountIds)}>
            {pm.enable}
          </PrimaryButton>
          <TextButton isDisabled={busy} onPress={answer}>
            {pm.noThanks}
          </TextButton>
        </section>
      ) : null}
      {turnedOn ? <RecentDialog accountIds={turnedOn} onClose={close} /> : null}
    </>
  );
}
