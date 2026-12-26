import { useLayoutEffect } from 'react';
import { p } from '../../pages/strings.ts';
import { showSignedOutTheme } from '../../theme.ts';
import { AuthPage, Notice } from './AuthLayout.tsx';

/**
 * Shown alone while a sign-out has not reached the server (app/SignOutGuard.tsx, which sends it again). It is a
 * signed-out page, so it follows the computer like the others: in the person's own theme its sheet of paper would
 * stay light on a dark page, and the brand written on it could not be read.
 */
export function SignOutWaiting() {
  useLayoutEffect(showSignedOutTheme, []);
  return (
    <AuthPage title={p.signOut.waiting.title}>
      <Notice>{p.signOut.waiting.body}</Notice>
    </AuthPage>
  );
}
