import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { type AddressBook, useAddressBooks, useCarddavAccounts } from '../kit/addressBooks.ts';
import { Empty, ErrorText, Grid, Group, List, Loading, Note, Row, Status, TextButton } from '../kit/Kit.tsx';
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

  if (accounts.isPending || books.isPending) return <Loading />;
  if (accounts.isError || books.isError) return <ErrorText>{k.loadError}</ErrorText>;

  if (accounts.data.length === 0)
    return (
      <Empty>
        {t.noAccountBefore}
        <Link href="/settings/accounts" className={s.link}>
          {t.noAccountLink}
        </Link>
        {t.noAccountAfter}
      </Empty>
    );

  return (
    <Grid>
      {accounts.data.map((acc) => {
        const list = byAccount.get(acc.id) ?? [];
        return (
          <Group
            key={acc.id}
            title={acc.name}
            hint={acc.lastSyncAt ? t.syncedAgo(ago(acc.lastSyncAt) ?? '') : t.neverSynced}
            action={<SyncButton accountId={acc.id} name={acc.name} />}
          >
            {acc.lastError && <ErrorText>{acc.lastError}</ErrorText>}
            {list.length === 0 ? (
              <Note>{t.noBooks}</Note>
            ) : (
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
          </Group>
        );
      })}
    </Grid>
  );
}
