import { useState } from 'react';
import { Select } from '../Controls.tsx';
import { Empty, ErrorText, Group, Loading, Row } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { ServerFiltersBody } from './ServerFilters.tsx';
import { useSieveAccounts, useSieveStatus } from './sieveApi.tsx';
import { rt } from './strings.ts';

/**
 * Réglages > Courrier > Filtres du serveur de mail: what the mail server itself runs, account by account. The
 * out-of-office reply has its own group (Réponse automatique), which also writes the server's Sieve vacation.
 */
export function ServerFilters() {
  const accounts = useSieveAccounts();
  const [picked, setPicked] = useState('');
  const account = accounts.sieve.find((a) => a.id === picked) ?? accounts.sieve[0];
  const accountId = account?.id ?? '';
  const status = useSieveStatus(accountId);

  const serverAccounts = accounts.isPending ? (
    <Loading />
  ) : accounts.isError ? (
    <ErrorText>{k.loadError}</ErrorText>
  ) : !account ? (
    <Empty>{rt.noSieveAccount}</Empty>
  ) : null;

  return (
    <Group title={rt.server} bare>
      {serverAccounts ?? (
        <>
          <Row label={rt.account2}>
            <Select
              aria-label={rt.accountPick}
              value={accountId}
              options={accounts.sieve.map((a) => ({ value: a.id, label: a.name }))}
              onChange={setPicked}
            />
          </Row>
          <ServerFiltersBody accountId={accountId} query={status} />
        </>
      )}
    </Group>
  );
}
