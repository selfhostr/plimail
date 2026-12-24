// Small pieces shared by the groups of Données.

import { ApiError, route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useId } from 'react';
import { api, useAccounts } from '../../app/api.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { plain } from '../../app/plain/strings.ts';
import { kit } from '../kit/Kit.tsx';
import s from './Data.module.css';
import { d } from './strings.ts';

export function Select({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <span className={s.selectWrap}>
      <label htmlFor={id} className={s.selectLabel}>
        {label}
      </label>
      <select
        id={id}
        className={`${kit.input} ${s.select}`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.length === 0 && <option value="">{d.none}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/** The value if it is one of the options, else the first option: a select never holds a stale choice. */
export function pick(value: string, options: readonly { value: string }[]): string {
  return options.some((o) => o.value === value) ? value : (options[0]?.value ?? '');
}

export function Progress({ label, value, max = 100 }: { label: string; value: number; max?: number }) {
  return <progress className={s.progress} aria-label={label} value={value} max={max} />;
}

/** The account and folder pickers of the mail export and import. */
export function useAccountFolders(accountId: string) {
  const accounts = useAccounts();
  const list = accounts.data ?? [];
  const account = pick(
    accountId,
    list.map((a) => ({ value: a.id })),
  );
  const folders = useQuery({
    queryKey: ['mail.listFolders', { id: account }],
    enabled: account !== '',
    queryFn: ({ signal }) => api.call(route('mail.listFolders'), { params: { id: account } }, { signal }),
  });
  return {
    accounts: list.map((a) => ({ value: a.id, label: `${a.name} (${a.email_address})` })),
    folders: (folders.data ?? [])
      .filter((f) => !f.no_select)
      .sort((x, y) => Number(y.special_use === '\\Inbox') - Number(x.special_use === '\\Inbox'))
      .map((f) => ({ value: f.path, label: f.name })),
    account,
    isPending: accounts.isPending,
  };
}

export function whyFailed(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return d.unavailable;
  if (err instanceof ApiError) return plainMessage(err.message) ?? plain.unknown;
  return d.networkError;
}

export function Controls({ children }: { children: ReactNode }) {
  return <span className={s.controls}>{children}</span>;
}
