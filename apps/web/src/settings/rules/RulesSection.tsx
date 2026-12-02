import { useState } from 'react';
import { Select } from '../Controls.tsx';
import f from '../Fields.module.css';
import { Empty, ErrorText, Grid, Group, Loading, Row, Status } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { BlockList } from './BlockList.tsx';
import { PlimailRules } from './PlimailRules.tsx';
import { ServerFiltersBody } from './ServerFilters.tsx';
import { loadErrorText, useSieveAccounts, useSieveStatus } from './sieveApi.tsx';
import { rt } from './strings.ts';
import { VacationForm } from './Vacation.tsx';

/** Réglages > Règles et filtres: Plimail's own rules and the block list, then what the mail server runs. */
export function RulesSection() {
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
    <div className={f.page}>
      <Grid>
        <PlimailRules />
        <BlockList />
        <Group title={rt.server} hint={rt.serverHint}>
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
        <Group title={rt.vacation} hint={rt.vacationHint}>
          {serverAccounts ??
            (status.isPending ? (
              <Loading />
            ) : status.data?.supported ? (
              <>
                <Status tone="muted">{account?.name}</Status>
                <VacationForm key={accountId} accountId={accountId} status={status.data} />
              </>
            ) : status.isError ? (
              <ErrorText>{loadErrorText(status.error)}</ErrorText>
            ) : (
              <Status tone="warn">{rt.notSupported}</Status>
            ))}
        </Group>
      </Grid>
    </div>
  );
}
