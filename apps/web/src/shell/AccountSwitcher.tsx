// The account switcher: the other Plimail users signed in on this browser, a switch to one of them without
// signing in again, and "add a user" (the sign-in page, the current user staying signed in). It sits in the
// profile menu, just above "Se déconnecter"; the sign-in page lists the same users. A switch forgets every
// cached answer of the previous user and the socket follows the new one (Gate, live.ts).
import { type CallResult, type RouteById, route } from '@plimail/client';
import { Button, IconContacts, IconPlus } from '@plimail/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Header, MenuItem, MenuSection } from 'react-aria-components';
import { announceSwitch, setExpectedUser } from '../app/activeUser.ts';
import { api } from '../app/api.ts';
import s from './AccountSwitcher.module.css';
import { acc } from './accountStrings.ts';

export type BrowserSession = CallResult<RouteById<'auth.browserSessions'>>['sessions'][number];

/** Menu keys of the switcher start with this; the profile menu leaves them to their own handlers. */
export const ACCOUNT_KEY = 'account:';

export const BROWSER_SESSIONS_KEY = ['auth.browserSessions'] as const;

export function useBrowserSessions() {
  return useQuery({
    queryKey: BROWSER_SESSIONS_KEY,
    queryFn: ({ signal }) => api.call(route('auth.browserSessions'), {}, { signal }),
    staleTime: 0,
  });
}

const nameOf = (u: BrowserSession['user']) => u.displayName ?? u.username;

/** Switch and add. Both leave nothing of the current user in the page. */
export function useAccountSwitch() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return {
    async switchTo(id: string) {
      const { user } = await api.call(route('auth.switchBrowserSession'), { params: { id } });
      // From now on every call is for the new user (the server refuses it if yet another tab switched).
      setExpectedUser(user.id);
      announceSwitch(user.id);
      // Every answer of the previous user goes; the queries on screen start over for the new one (a plain
      // `clear()` would leave them waiting), and the Gate mounts the app afresh once `auth.me` says who.
      queryClient.getMutationCache().clear();
      await queryClient.resetQueries();
      await router.navigate({ to: '/mail', replace: true } as never);
    },
    async addUser() {
      await api.call(route('auth.addBrowserSession'));
      setExpectedUser(null);
      announceSwitch(null);
      queryClient.clear();
      await router.navigate({ to: '/login', replace: true } as never);
    },
  };
}

/** The switcher's part of the profile menu. Renders nothing until the list is known. */
export function AccountSection({
  itemClass,
  iconClass,
}: {
  itemClass?: string | undefined;
  iconClass?: string | undefined;
}) {
  const sessions = useBrowserSessions();
  const { switchTo, addUser } = useAccountSwitch();
  const queryClient = useQueryClient();
  if (!sessions.data) return null;
  const others = sessions.data.sessions.filter((x) => !x.active);
  const full = sessions.data.sessions.length >= sessions.data.max;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: BROWSER_SESSIONS_KEY });
  return (
    <MenuSection className={s.section}>
      {others.length ? <Header className={s.header}>{acc.section}</Header> : null}
      {others.map((x) => (
        <MenuItem
          key={x.id}
          id={`${ACCOUNT_KEY}${x.id}`}
          className={itemClass}
          textValue={acc.switchTo(nameOf(x.user))}
          onAction={() => void switchTo(x.id).catch(refresh)}
        >
          <IconContacts className={iconClass} />
          {acc.switchTo(nameOf(x.user))}
          {x.locked ? <span className={s.hint}>({acc.locked})</span> : null}
        </MenuItem>
      ))}
      <MenuItem
        id={`${ACCOUNT_KEY}add`}
        className={itemClass}
        isDisabled={full}
        textValue={acc.add}
        onAction={() => void addUser().catch(refresh)}
      >
        <IconPlus className={iconClass} />
        {acc.add}
        {full ? <span className={s.hint}>({acc.full(sessions.data.max)})</span> : null}
      </MenuItem>
    </MenuSection>
  );
}

/** On the sign-in page: the users still signed in on this browser, one press away. */
export function SignedInUsers() {
  const sessions = useBrowserSessions();
  const { switchTo } = useAccountSwitch();
  const [error, setError] = useState(false);
  const others = sessions.data?.sessions.filter((x) => !x.active) ?? [];
  if (!others.length) return null;
  return (
    <section aria-label={acc.signedInHere}>
      <ul className={s.users}>
        {others.map((x) => (
          <li key={x.id}>
            <Button
              onPress={() =>
                void switchTo(x.id).catch(() => {
                  setError(true);
                  void sessions.refetch();
                })
              }
            >
              {acc.continueAs(nameOf(x.user))}
            </Button>
          </li>
        ))}
      </ul>
      {error ? <p role="alert">{acc.failed}</p> : null}
    </section>
  );
}
