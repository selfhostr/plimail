// How an address of Google or Microsoft is signed in on this instance (specs/api/oauth.md, "One way in: the
// address"): the only place that decides it.
import type { AutodiscoverSignIn } from '@plimail/contract';
import type { OAuthSignIn } from './service.ts';
import { MS_CONSUMERS_TENANT, type SignInConfig } from './signin.ts';

/** The tenants an app of the instance may sign a personal account in with. */
const TAKES_PERSONAL = new Set(['common', 'consumers', MS_CONSUMERS_TENANT]);

/** Whether the instance's own Microsoft app can sign this kind of account in. */
function ownAppTakes(config: SignInConfig, personal: boolean): boolean {
  const tenant = config.microsoft?.tenantId;
  if (!tenant) return false;
  return personal ? TAKES_PERSONAL.has(tenant) : tenant !== 'consumers' && tenant !== MS_CONSUMERS_TENANT;
}

export function signInMethod(
  oauth: Pick<OAuthSignIn, 'config' | 'device'> | undefined,
  provider: 'google' | 'microsoft' | null,
  personalMicrosoft: boolean,
): AutodiscoverSignIn {
  if (provider === 'google') return oauth?.config.google ? 'redirect' : 'password';
  if (provider !== 'microsoft') return 'password';
  if (personalMicrosoft && oauth?.device) return 'code';
  // Microsoft takes no password any more for either kind of account.
  return ownAppTakes(oauth?.config ?? {}, personalMicrosoft) ? 'redirect' : 'unavailable';
}
