import { ToggleButton } from 'react-aria-components';
import type { Account } from '../app/api.ts';
import { AccountDot } from './AccountDot.tsx';
import s from './Accounts.module.css';
import { m } from './strings.ts';
import { accountUnread, type UnreadCounts, unreadText } from './unread.ts';

/**
 * The quick filter of the unified inbox: one account at a time, or all of them. Each chip carries the unread
 * count the server gave, with a tilde and a spoken caveat when that count is not fresh.
 */
export function AccountFilter({
  accounts,
  counts,
  value,
  onChange,
}: {
  accounts: readonly Account[];
  counts: UnreadCounts | undefined;
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  return (
    <fieldset aria-label={m.filter.label} className={s.filter}>
      <Chip selected={value === undefined} onPress={() => onChange(undefined)}>
        {m.filter.all}
      </Chip>
      {accounts.map((a) => {
        const u = accountUnread(counts, a.id);
        const text = unreadText(u);
        return (
          <Chip
            key={a.id}
            selected={value === a.id}
            onPress={() => onChange(value === a.id ? undefined : a.id)}
          >
            <AccountDot color={a.color} />
            {a.name}
            {text ? (
              <>
                <span aria-hidden="true" className={`${s.count} ${u.state === 'stale' ? s.stale : ''}`}>
                  {text}
                </span>
                <span className="sr-only">
                  {', '}
                  {u.state === 'stale' ? m.unreadStale(u.count) : m.unread(u.count)}
                </span>
              </>
            ) : null}
          </Chip>
        );
      })}
    </fieldset>
  );
}

function Chip(props: { selected: boolean; onPress: () => void; label?: string; children: React.ReactNode }) {
  return (
    <ToggleButton
      className={s.chip}
      isSelected={props.selected}
      onChange={props.onPress}
      data-pressed-on={props.selected || undefined}
    >
      {props.children}
    </ToggleButton>
  );
}
