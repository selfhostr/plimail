/** Réglages > Comptes: the mail accounts with their sync state, then CalDAV calendars and CardDAV books. */
import { Grid } from '../kit/Kit.tsx';
import { CaldavGroup, CarddavGroup } from './DavAccounts.tsx';
import { MailAccounts } from './MailAccounts.tsx';

export function AccountsSection() {
  return (
    <Grid>
      <MailAccounts />
      <CaldavGroup />
      <CarddavGroup />
    </Grid>
  );
}
