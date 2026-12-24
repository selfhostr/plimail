// A Google account without a Google app on this server: the address, the two steps to an app password, its field.
import { ProviderHelp } from '../../onboarding/ProviderHelp.tsx';
import { FailureNotice } from '../../status/FailureNotice.tsx';
import { ErrorText, Field, Status } from '../kit/Kit.tsx';
import { failureOf } from './failure.ts';
import type { StepView } from './StepDialog.tsx';
import { a } from './strings.ts';
import type { AccountForm } from './useAccountForm.ts';

export function googleStep(f: AccountForm): StepView {
  const { draft, set, test, testRunning, detect, save } = f;
  const said = failureOf(test, draft.email.trim());
  // The steps to an app password are right below: only what to check is left to say.
  const refused = said?.kind === 'app_password' || said?.kind === 'password';
  const failure = said && refused ? { ...said, ...a.form.googleRefused } : said;
  return {
    body: (
      <>
        {failure && <FailureNotice view={failure} />}
        <Field
          label={a.form.email}
          type="email"
          value={draft.email}
          onChange={(v) => set('email', v)}
          autoComplete="email"
          autoFocus={draft.email === ''}
        />
        <ProviderHelp provider="google" />
        <Field
          label={a.form.appPassword}
          type="password"
          value={draft.password}
          onChange={(v) => {
            set('password', v);
            f.setPasswordError(null);
          }}
          autoComplete="off"
          autoFocus={draft.email !== ''}
          error={f.passwordError}
        />
        {testRunning && (
          <Status tone="busy" live>
            {a.test.running}
          </Status>
        )}
        {f.error && <ErrorText>{f.error}</ErrorText>}
      </>
    ),
    action: {
      label: f.failedTest ? a.form.submitAnyway : a.form.submitAdd,
      run: f.submitGoogle,
      disabled: !f.base,
    },
    pending: testRunning || detect.isPending || save.isPending,
  };
}
