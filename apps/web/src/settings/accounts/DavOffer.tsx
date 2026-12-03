// After a mail account is added: its calendar and contacts servers, looked up by the server with the account's
// own password (`dav.discover`), offered as two boxes that start unticked. Ticked ones are created through the
// usual routes (`calendar.addAccountFromMail`, `addressBooks.addAccount` with the mail account): the password
// stays on the server. Used by Réglages > Comptes (a second dialog) and the first-run page (a section).
import { type CallResult, type RouteById, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { Check, Status } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { a } from './strings.ts';

export type DavDiscovery = CallResult<RouteById<'dav.discover'>>;

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export type DavTarget = { serverUrl: string; host: string; suggested: boolean };

/** What a kind offers: a server confirmed with the password, or an SRV target the user must recognise. */
export function targetOf(found: DavDiscovery | undefined, kind: 'caldav' | 'carddav'): DavTarget | null {
  const sure = found?.[kind];
  if (sure) return { serverUrl: sure.serverUrl, host: hostOf(sure.serverUrl), suggested: false };
  const hint = found?.suggestions.find((x) => x.kind === kind);
  return hint ? { serverUrl: hint.serverUrl, host: hint.host, suggested: true } : null;
}

export function useDavOffer(accountId: string) {
  const qc = useQueryClient();
  const discovery = useQuery({
    queryKey: ['dav.discover', accountId],
    queryFn: ({ signal }) => api.call(route('dav.discover'), { body: { accountId } }, { signal }),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const [calendar, setCalendar] = useState(false);
  const [contacts, setContacts] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const found = discovery.data;
  const calTarget = targetOf(found, 'caldav');
  const cardTarget = targetOf(found, 'carddav');
  const wantCalendar = calendar && !!calTarget;
  const wantContacts = contacts && !!cardTarget;

  const enable = useMutation({
    mutationFn: async () => {
      const failed: string[] = [];
      if (wantCalendar && calTarget) {
        await api
          .call(route('calendar.addAccountFromMail'), {
            body: { accountId, serverUrl: calTarget.serverUrl },
          })
          .catch(() => failed.push(a.davOffer.calendarError));
      }
      if (wantContacts && cardTarget) {
        await api
          .call(route('addressBooks.addAccount'), {
            body: { serverUrl: cardTarget.serverUrl, mailAccountId: accountId },
          })
          .catch(() => failed.push(a.davOffer.contactsError));
      }
      return failed;
    },
    onSuccess: (failed) => {
      setErrors(failed);
      void qc.invalidateQueries({ queryKey: ['calendar.listAccounts'] });
      void qc.invalidateQueries({ queryKey: ['addressBooks.listAccounts'] });
    },
  });

  /** Nothing to offer: the lookup failed, or found neither server. */
  const nothing = discovery.isError || (found !== undefined && !calTarget && !cardTarget);
  return {
    discovery,
    found,
    calTarget,
    cardTarget,
    nothing,
    calendar,
    setCalendar,
    contacts,
    setContacts,
    ticked: wantCalendar || wantContacts,
    enable,
    errors,
  };
}

export type DavOfferState = ReturnType<typeof useDavOffer>;

/** The status line, or the two boxes. */
export function DavOfferFields({ offer }: { offer: DavOfferState }) {
  const { discovery, found } = offer;
  if (discovery.isPending) {
    return (
      <div role="status" className={s.fieldGroup}>
        <Status tone="busy">{a.davOffer.searching}</Status>
      </div>
    );
  }
  if (discovery.isError || !found) return <p className={s.hintBox}>{a.davOffer.failed}</p>;
  if (offer.nothing) {
    return <p className={s.hintBox}>{found.authFailed ? a.davOffer.refused : a.davOffer.none}</p>;
  }
  const done = offer.enable.isSuccess && offer.errors.length === 0;
  return (
    <div className={s.fieldGroup}>
      <p className={s.hintBox}>{a.davOffer.intro}</p>
      {offer.calTarget && (
        <TargetCheck
          label={a.davOffer.calendar}
          target={offer.calTarget}
          checked={offer.calendar}
          onChange={offer.setCalendar}
        />
      )}
      {offer.cardTarget && (
        <TargetCheck
          label={a.davOffer.contacts}
          target={offer.cardTarget}
          checked={offer.contacts}
          onChange={offer.setContacts}
        />
      )}
      {done && (
        <div role="status">
          <Status tone="ok">{a.davOffer.enabled}</Status>
        </div>
      )}
      {offer.errors.map((e) => (
        <p key={e} role="alert" className={s.hintBox}>
          {e}
        </p>
      ))}
    </div>
  );
}

/** One box. A suggested server was never contacted: its host is spelled out so the user can recognise it. */
function TargetCheck({
  label,
  target,
  checked,
  onChange,
}: {
  label: string;
  target: DavTarget;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <>
      <Check label={`${label} (${a.davOffer.on(target.host)})`} checked={checked} onChange={onChange} />
      {target.suggested && <p className={s.hintBox}>{a.davOffer.suggested(target.host)}</p>}
    </>
  );
}
