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
  const wantCalendar = calendar && !!found?.caldav;
  const wantContacts = contacts && !!found?.carddav;

  const enable = useMutation({
    mutationFn: async () => {
      const failed: string[] = [];
      if (wantCalendar && found?.caldav) {
        await api
          .call(route('calendar.addAccountFromMail'), {
            body: { accountId, serverUrl: found.caldav.serverUrl },
          })
          .catch(() => failed.push(a.davOffer.calendarError));
      }
      if (wantContacts && found?.carddav) {
        await api
          .call(route('addressBooks.addAccount'), {
            body: { serverUrl: found.carddav.serverUrl, mailAccountId: accountId },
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
  const nothing = discovery.isError || (found !== undefined && !found.caldav && !found.carddav);
  return {
    discovery,
    found,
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
      {found.caldav && (
        <Check
          label={`${a.davOffer.calendar} (${a.davOffer.on(hostOf(found.caldav.serverUrl))})`}
          checked={offer.calendar}
          onChange={offer.setCalendar}
        />
      )}
      {found.carddav && (
        <Check
          label={`${a.davOffer.contacts} (${a.davOffer.on(hostOf(found.carddav.serverUrl))})`}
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
