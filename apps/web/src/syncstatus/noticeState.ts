// The read and cleared state of the notices derived in the browser, per user, kept in localStorage. Losing
// it (private window, cleared site data) only shows those notices again as unread.
import { useState } from 'react';
import { type LocalState, withLocal } from './notices.ts';

const empty: LocalState = { read: [], cleared: [] };

const keyOf = (userId: string) => `plimail.notices.${userId}`;

export function loadLocal(userId: string): LocalState {
  try {
    const raw = localStorage.getItem(keyOf(userId));
    const parsed = raw ? (JSON.parse(raw) as Partial<LocalState>) : null;
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    return parsed ? { read: list(parsed.read), cleared: list(parsed.cleared) } : empty;
  } catch {
    return empty;
  }
}

function save(userId: string, state: LocalState) {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(state));
  } catch {
    // Storage refused: the state lasts as long as the page.
  }
}

export function useLocalNotices(userId: string | undefined) {
  const [state, setState] = useState<{ user: string | undefined; value: LocalState }>(() => ({
    user: userId,
    value: userId ? loadLocal(userId) : empty,
  }));
  // Signed in as someone else, or the user arrived after the first render: read that user's state.
  const current = state.user === userId ? state.value : userId ? loadLocal(userId) : empty;
  if (state.user !== userId) setState({ user: userId, value: current });
  const update = (change: { read?: readonly string[]; cleared?: readonly string[] }) => {
    if (!userId) return;
    const next = withLocal(current, change);
    save(userId, next);
    setState({ user: userId, value: next });
  };
  return [current, update] as const;
}
