import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Select } from '../Controls.tsx';
import f from '../Fields.module.css';
import { Empty, ErrorText, Grid, Group, Loading, Note, Row } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { BlockList } from './BlockList.tsx';
import { PlimailRules } from './PlimailRules.tsx';
import { ServerFiltersBody } from './ServerFilters.tsx';
import { useSieveAccounts, useSieveStatus } from './sieveApi.tsx';
import { rt } from './strings.ts';

/**
 * Réglages > Règles et filtres: Plimail's own rules and the block list, then what the mail server runs. The
 * out-of-office reply has its own section (Répondeur), which also writes the server's Sieve vacation.
 */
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
        <Group title={rt.server} info={rt.serverHint}>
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
        <Group title={rt.vacation}>
          <Note>
            {rt.vacationMoved}{' '}
            <Link to="/settings/$section" params={{ section: 'mail' }} hash="autoreply">
              {rt.vacationMovedLink}
            </Link>
          </Note>
        </Group>
      </Grid>
    </div>
  );
}
