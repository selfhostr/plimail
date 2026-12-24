import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { type AddressBook, useAddressBooks, useCarddavAccounts } from '../kit/addressBooks.ts';
import { Empty, ErrorText, Group, List, Loading, Row, Status, TextButton } from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import s from './Contacts.module.css';
import { t } from './strings.ts';

function SyncButton({ accountId, name }: { accountId: string; name: string }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const sync = useMutation({
    mutationFn: () => api.call(route('addressBooks.syncAccount'), { params: { id: accountId } }),
    onMutate: () => setMessage(null),
    onSuccess: (r) =>
      setMessage(r.ok ? { tone: 'ok', text: t.syncOk } : { tone: 'bad', text: t.syncFailed(r.error ?? '') }),
    onError: (e) => {
      const status = e instanceof Error && 'status' in e ? e.status : 0;
      setMessage({
        tone: 'bad',
        text: status === 409 ? t.syncBusy : status === 429 ? t.syncLimited : k.saveError,
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['addressBooks.list'] });
      void queryClient.invalidateQueries({ queryKey: ['addressBooks.listAccounts'] });
    },
  });
  return (
    <>
      <TextButton aria-label={t.syncLabel(name)} onPress={() => sync.mutate()} isDisabled={sync.isPending}>
        {sync.isPending ? t.syncing : t.sync}
      </TextButton>
      {message &&
        (message.tone === 'ok' ? (
          <Status tone="ok" text>
            {message.text}
          </Status>
        ) : (
          <ErrorText>{message.text}</ErrorText>
        ))}
    </>
  );
}

function bookHint(book: AddressBook): string {
  return [t.contacts(book.contactCount), book.readOnly ? t.readOnly : null].filter(Boolean).join(' · ');
}

/** Réglages > Contacts. */
export function ContactsSection() {
  const accounts = useCarddavAccounts();
  const books = useAddressBooks();

  const byAccount = useMemo(() => {
    const out = new Map<string, AddressBook[]>();
    for (const b of books.data ?? []) out.set(b.accountId, [...(out.get(b.accountId) ?? []), b]);
    return out;
  }, [books.data]);

  if (accounts.isPending || books.isPending || accounts.isError || books.isError)
    return (
      <Group title={t.title} at="contacts">
        {accounts.isError || books.isError ? <ErrorText>{k.loadError}</ErrorText> : <Loading />}
      </Group>
    );

  if (accounts.data.length === 0)
    return (
      <Group title={t.title} at="contacts">
        <Empty>
          {t.noAccountBefore}
          <Link href="/settings/accounts" className={s.link}>
            {t.noAccountLink}
          </Link>
          {t.noAccountAfter}
        </Empty>
      </Group>
    );

  return (
    <Group title={t.title} at="contacts">
      {accounts.data.map((acc) => {
        const list = byAccount.get(acc.id) ?? [];
        return (
          <Fragment key={acc.id}>
            <Row
              label={acc.name}
              setting={t.title}
              hint={[
                t.contacts(list.reduce((n, b) => n + b.contactCount, 0)),
                acc.lastSyncAt ? t.syncedAgo(ago(acc.lastSyncAt) ?? '') : t.neverSynced,
              ].join(' · ')}
            >
              <SyncButton accountId={acc.id} name={acc.name} />
            </Row>
            {acc.lastError && <ErrorText>{acc.lastError}</ErrorText>}
            {/* One book is its account: the line above says it all, unless something is wrong with it. */}
            {(list.length > 1 || list.some((b) => b.lastError || b.readOnly)) && (
              <List label={t.listLabel(acc.name)}>
                {list.map((b) => (
                  <li key={b.id}>
                    <Row label={b.name} hint={bookHint(b)}>
                      {b.lastError && <Status tone="bad">{b.lastError}</Status>}
                    </Row>
                  </li>
                ))}
              </List>
            )}
          </Fragment>
        );
      })}
    </Group>
  );
}
