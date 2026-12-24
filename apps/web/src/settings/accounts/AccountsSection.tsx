/** Réglages > Comptes: the mail accounts with their sync state, then the calendars and the address books. */
import { Groups } from '../kit/Kit.tsx';
import { CaldavGroup, CarddavGroup } from './DavAccounts.tsx';
import { MailAccounts } from './MailAccounts.tsx';

export function AccountsSection() {
  return (
    <Groups>
      <MailAccounts span={2} />
      <CaldavGroup />
      <CarddavGroup />
    </Groups>
  );
}
