// Every address the user can send from: each account's own address, then its aliases. The `value` is the
// composer's `from` (and the `defaultSender` preference): `account:<id>` or `alias:<aliasId>:<accountId>`.
import type { Account } from '../app/api.ts';
import { sortAccounts } from './order.ts';
import { accountIdentity, aliasIdentity } from './reply.ts';

export type Identity = {
  value: string;
  accountId: string;
  aliasId?: string;
  /** The account's name, for a menu that says which mailbox an address belongs to. */
  accountName: string;
  /** The name that goes out with the address. */
  name: string;
  email: string;
  replyTo: string | null;
  /** The account's own address, as opposed to an alias. */
  primary: boolean;
};

export function identitiesOf(accounts: readonly Account[]): Identity[] {
  // A disabled account does not send.
  return sortAccounts(accounts.filter((a) => a.enabled !== false)).flatMap((a) => [
    {
      value: accountIdentity(a.id),
      accountId: a.id,
      accountName: a.name,
      name: a.sender_name?.trim() || a.name,
      email: a.email_address,
      replyTo: null,
      primary: true,
    },
    ...a.aliases.map((al) => ({
      value: aliasIdentity(al.id, a.id),
      accountId: a.id,
      aliasId: al.id,
      accountName: a.name,
      name: al.name,
      email: al.email,
      replyTo: al.reply_to,
      primary: false,
    })),
  ]);
}

/** The identity a new mail starts from: the chosen default if it still exists, else the first account's own. */
export function defaultIdentity(
  identities: readonly Identity[],
  pref: string | undefined,
): Identity | undefined {
  return identities.find((i) => i.value === pref) ?? identities[0];
}

/** `"Nom" <adresse>` as the From line reads. */
export function identityLabel(i: Pick<Identity, 'name' | 'email'>): string {
  return i.name ? `${i.name} <${i.email}>` : i.email;
}

/** The line in the composer's « De » menu: who, and which address. */
export function identityOption(i: Pick<Identity, 'aliasId' | 'name' | 'accountName' | 'email'>): string {
  return `${i.aliasId ? i.name || i.accountName : i.accountName} · ${i.email}`;
}
