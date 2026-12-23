import type { ReactNode } from 'react';
import type { Account } from '../app/api.ts';
import s from './Accounts.module.css';
import { accountColor, safeColor } from './palette.ts';

export function AccountDot({ color, className }: { color: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-account-dot
      className={className ? `${s.dot} ${className}` : s.dot}
      style={{ background: safeColor(color) }}
    />
  );
}

/** The dot and the account's name: where a message is read, to say which mailbox it came to. */
export function AccountTag({
  account,
  children,
}: {
  account: Pick<Account, 'name'> & { color: string | null; id?: string };
  children?: ReactNode;
}) {
  return (
    <span className={s.tag} data-account-tag>
      {account.color === null ? null : (
        <AccountDot color={accountColor({ id: account.id ?? account.name, color: account.color })} />
      )}
      {children ?? account.name}
    </span>
  );
}

/** `color` is null where the user turned the account colours off (Réglages > Courrier): the name stays. */
export type AccountMark = { name: string; color: string | null };

/** Id to mark, only when there is more than one account (a single mailbox needs no telling apart). */
export function accountMarks(
  accounts: readonly Pick<Account, 'id' | 'name' | 'color'>[] | undefined,
  colors = true,
) {
  if (!accounts || accounts.length < 2) return undefined;
  return new Map<string, AccountMark>(
    accounts.map((a) => [a.id, { name: a.name, color: colors ? accountColor(a) : null }]),
  );
}
