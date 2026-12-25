import { Button } from '@plimail/ui';
import { useLayoutEffect } from 'react';
import { continueAfresh, type Restoring } from '../app/restoring.ts';
import s from '../screens/auth/Auth.module.css';
import { AuthPage, Form, Notice } from '../screens/auth/AuthLayout.tsx';
import { showSignedOutTheme } from '../theme.ts';
import { ad } from './strings.ts';

/** A restore, from its start to « Continuer », alone on the screen (app/RestoreGuard.tsx). */
export function RestoreScreen({ state }: { state: Restoring }) {
  const b = ad.backup;
  // The frame of the sign-in pages, and so their colours; the Gate gives the chosen theme back.
  useLayoutEffect(showSignedOutTheme, []);
  if (state.at === 'running')
    return (
      <AuthPage title={b.runningTitle}>
        <Notice>{`${b.running} ${state.progress}`}</Notice>
        <p className={s.hint}>{`${b.keepOpen} ${b.slow}`}</p>
      </AuthPage>
    );
  if (state.at === 'elsewhere')
    return (
      <AuthPage title={b.runningTitle}>
        <Notice>{b.elsewhere}</Notice>
        <Form onSubmit={continueAfresh}>
          <Button type="submit">{b.reload}</Button>
        </Form>
      </AuthPage>
    );
  const { title, text, action } =
    state.at === 'lost'
      ? { title: b.lostTitle, text: b.lost, action: b.continue }
      : {
          title: state.result.alreadyRestored ? b.doneNothingTitle : b.doneTitle,
          text: state.result.alreadyRestored ? b.doneNothing : b.done(state.result.rows),
          action: state.result.signedOut ? b.signIn : b.continue,
        };
  return (
    <AuthPage title={title}>
      <Notice>{text}</Notice>
      {state.at === 'done' ? (
        <p className={s.hint}>{state.result.signedOut ? b.doneSignedOut : b.doneSignedIn}</p>
      ) : null}
      <Form onSubmit={continueAfresh}>
        <Button type="submit" variant="primary" className={s.submit} autoFocus>
          {action}
        </Button>
      </Form>
    </AuthPage>
  );
}
