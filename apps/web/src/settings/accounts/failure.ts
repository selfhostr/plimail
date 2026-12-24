import { describeFailure, type FailureView } from '../../onboarding/errors.ts';
import { t } from '../../strings.ts';
import type { Test } from './useAccountForm.ts';

/** What the connection test said, as a failure the person can act on; null while it has not failed. */
export function failureOf(test: Test | null, email: string): FailureView | null {
  if (!test || test.state === 'running') return null;
  if (test.state === 'done') {
    const bad = !test.imap.ok ? test.imap : test.smtp && !test.smtp.ok ? test.smtp : null;
    return bad && !bad.ok ? describeFailure({ code: bad.code, raw: bad.error ?? '', email }) : null;
  }
  if (test.state === 'jmap') return null;
  if (test.state === 'invalid') return describeFailure({ invalidServer: true, raw: test.message, email });
  if (test.state === 'tooMany')
    return { ...describeFailure({ email }), title: t.onboarding.tooMany, hint: '' };
  return describeFailure({ offline: true, email });
}
