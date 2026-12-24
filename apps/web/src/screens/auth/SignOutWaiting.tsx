import { AuthPage, Notice } from './AuthLayout.tsx';
import { a } from './strings.ts';

/** Shown alone while a sign-out has not reached the server (app/SignOutGuard.tsx, which sends it again). */
export function SignOutWaiting() {
  return (
    <AuthPage title={a.signOutWaiting.title}>
      <Notice>{a.signOutWaiting.body}</Notice>
    </AuthPage>
  );
}
