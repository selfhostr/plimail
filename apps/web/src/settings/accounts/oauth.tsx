// Signing a Google or Microsoft account in with the provider (specs/api/oauth.md): the notice that says how the
// last sign-in ended. The sign-in itself starts from the address (useAccountForm) or from a broken account's link.
import { route } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import { api } from '../../app/api.ts';
import { FailureNotice } from '../../status/FailureNotice.tsx';
import { kit } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import type { OAuthProvider } from './oauthParams.ts';
import { a } from './strings.ts';

type Outcome =
  | { ok: true; provider: OAuthProvider; email: string; created: boolean }
  | { ok: false; provider: OAuthProvider; error: string; signedInAs?: string; expected?: string };

/** Reads, once, the `oauth_*` parameters the server put in the address, and removes them from it. */
function takeParams(): { error: string | null; success: string | null; stored: boolean } | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const error = url.searchParams.get('oauth_error');
  const success = url.searchParams.get('oauth_success');
  const stored = url.searchParams.get('oauth_result') === '1';
  if (!error && !success && !stored) return null;
  for (const k of ['oauth_error', 'oauth_success', 'oauth_result']) url.searchParams.delete(k);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return { error, success, stored };
}

/** What the last sign-in came to, after the provider sent the browser back here. */
export function OAuthResultNotice() {
  const queryClient = useQueryClient();
  const [params] = useState(takeParams);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!params) return;
    void queryClient.invalidateQueries({ queryKey: ['accounts.list'] });
    if (!params.stored) {
      if (params.error) setOutcome({ ok: false, provider: 'google', error: params.error });
      return;
    }
    api
      .call(route('oauth.result'), {})
      .then((r) => setOutcome((r.result as Outcome | null) ?? null))
      .catch(() => {
        if (params.error) setOutcome({ ok: false, provider: 'google', error: params.error });
      });
  }, [params, queryClient]);
  const text = outcome ? describeOutcome(outcome) : null;
  useAnnounce(outcome?.ok ? text?.title : null);
  if (!outcome || !text || dismissed) return null;
  if (outcome.ok) {
    return (
      <div role="status" className={s.hintBox}>
        <strong>{text.title}</strong> {text.hint}{' '}
        <button type="button" className={kit.textBtn} onClick={() => setDismissed(true)}>
          {a.oauth.close}
        </button>
      </div>
    );
  }
  return (
    <FailureNotice view={{ kind: 'unknown', title: text.title, hint: text.hint, action: 'retry' }}>
      <button type="button" className={kit.textBtn} onClick={() => setDismissed(true)}>
        {a.oauth.close}
      </button>
    </FailureNotice>
  );
}

const { wrongAccount: _wrong, ...plainErrors } = a.oauth.errors;
const errorTexts: Record<string, string | undefined> = plainErrors;

export function describeOutcome(o: Outcome): { title: string; hint: string } {
  const name = a.mail.oauth(o.provider);
  if (o.ok) return { title: a.oauth.linked(o.email), hint: o.created ? a.oauth.syncing : a.oauth.relinked };
  const hint =
    o.error === 'wrong_account' && o.signedInAs && o.expected
      ? a.oauth.errors.wrongAccount(o.signedInAs, o.expected)
      : (errorTexts[o.error] ?? a.oauth.errors.failed);
  return { title: a.oauth.failedTitle(name), hint };
}
