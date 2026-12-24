import { useLayoutEffect } from 'react';
import { showSignedOutTheme } from '../../theme.ts';
import { AuthPage, Notice } from './AuthLayout.tsx';
import { a } from './strings.ts';

/**
 * Shown alone while a sign-out has not reached the server (app/SignOutGuard.tsx, which sends it again). It is a
 * signed-out page, so it follows the computer like the others: in the person's own theme its sheet of paper would
 * stay light on a dark page, and the brand written on it could not be read.
 */
export function SignOutWaiting() {
  useLayoutEffect(showSignedOutTheme, []);
  return (
    <AuthPage title={a.signOutWaiting.title}>
      <Notice>{a.signOutWaiting.body}</Notice>
    </AuthPage>
  );
}
