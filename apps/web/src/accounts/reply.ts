// Which identity a reply goes out from: the account or alias the mail was addressed to, so that an answer to
// a mail received on the Factures alias does not leave from the personal address.
//
// The value is the `from` format of the composer (`account:<id>` or `alias:<aliasId>:<accountId>`, the
// format of the `defaultSender` preference).
import type { Account } from '../app/api.ts';

type Addr = { email: string };

export type ReceivedMail = {
  account_id: string;
  to_addresses: readonly Addr[] | null;
  cc_addresses: readonly Addr[] | null;
};

const norm = (s: string) => s.trim().toLowerCase();

export function accountIdentity(accountId: string): string {
  return `account:${accountId}`;
}

export function aliasIdentity(aliasId: string, accountId: string): string {
  return `alias:${aliasId}:${accountId}`;
}

/**
 * The receiving address wins: an alias among the recipients, else the account itself (a Bcc, a list or a
 * forward leaves no trace of the address). Same rule as the composer's own (screens/compose/ComposePane). Only the account the mail sits in is ever
 * considered: a reply never leaves from another account's server. `undefined` when the account is unknown,
 * the caller then uses its default sender.
 */
export function replyIdentity(mail: ReceivedMail, accounts: readonly Account[]): string | undefined {
  const account = accounts.find((a) => a.id === mail.account_id);
  if (!account) return undefined;
  const addressed = new Set(
    [...(mail.to_addresses ?? []), ...(mail.cc_addresses ?? [])].map((a) => norm(a.email)),
  );
  const alias = account.aliases.find((al) => addressed.has(norm(al.email)));
  if (alias) return aliasIdentity(alias.id, account.id);
  return accountIdentity(account.id);
}
