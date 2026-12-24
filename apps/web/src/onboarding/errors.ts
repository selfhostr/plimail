// What went wrong while connecting an account, in words the user can act on. The server gives a code
// (`AccountErrorCode` of the contract) and a raw text from the IMAP library; neither is shown as is.
import { t } from '../strings.ts';

export type Failure =
  | 'password'
  | 'app_password'
  | 'not_found'
  | 'unreachable'
  | 'port_closed'
  | 'tls_mismatch'
  | 'no_encryption'
  | 'certificate'
  | 'oauth_reauth'
  | 'oauth_config'
  | 'ms_imap'
  | 'invalid_server'
  | 'offline'
  | 'unknown';

/** What the screen offers next. `server` opens the server settings, `trust` accepts the certificate. */
export type FailureAction = 'password' | 'server' | 'trust' | 'retry' | 'reauth' | 'settings';

export type FailureView = { kind: Failure; title: string; hint: string; action: FailureAction };

type Provider = 'google' | 'icloud' | 'yahoo';

/** Providers that refuse the account password on IMAP and want an app password instead. */
export function appPasswordProvider(email: string): Provider | null {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'google';
  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') return 'icloud';
  if (/^yahoo\.|^ymail\.com$/.test(domain)) return 'yahoo';
  return null;
}

export const appPasswordLinks: Record<Provider, string> = {
  google: 'https://myaccount.google.com/apppasswords',
  icloud: 'https://account.apple.com/account/manage',
  yahoo: 'https://login.yahoo.com/account/security',
};

function classify(code: string | null, raw: string, email: string): Failure {
  if (code === 'oauth_reauth') return 'oauth_reauth';
  if (code === 'oauth_app_config') return 'oauth_config';
  if (code === 'ms_imap_disabled_personal' || code === 'ms_imap_disabled_work') return 'ms_imap';
  const text = raw.toLowerCase();
  // Before the certificate, which that text names too.
  if (/offers no encryption|upgrading connection with starttls/.test(text)) return 'no_encryption';
  if (/wrong version number|packet length|ssl3_get_record|unexpected eof|bad record mac/.test(text))
    return 'tls_mismatch';
  if (/certificate|self[- ]signed|cert_|unable to verify|altnames/.test(text)) return 'certificate';
  if (/enotfound|getaddrinfo|eai_again|name not resolved|dns/.test(text)) return 'not_found';
  if (/application-specific|app password|app-specific|web login required|webalert/.test(text))
    return 'app_password';
  if (code === 'auth_failed' || /authenticat|credentials|login failed|invalid password|\[auth/.test(text))
    return appPasswordProvider(email) ? 'app_password' : 'password';
  if (/greeting/.test(text)) return 'tls_mismatch';
  if (/econnrefused|connection refused/.test(text)) return 'port_closed';
  if (/etimedout|timeout|timed out|ehostunreach|enetunreach|econnreset/.test(text)) return 'unreachable';
  return 'unknown';
}

const actions: Record<Failure, FailureAction> = {
  password: 'password',
  app_password: 'password',
  not_found: 'server',
  unreachable: 'server',
  port_closed: 'server',
  tls_mismatch: 'server',
  no_encryption: 'server',
  certificate: 'trust',
  oauth_reauth: 'reauth',
  oauth_config: 'settings',
  ms_imap: 'settings',
  invalid_server: 'server',
  offline: 'retry',
  unknown: 'retry',
};

/** The copy for a failure. `raw` is only used to tell the kinds apart and for the `unknown` one. */
export function describeFailure(input: {
  code?: string | null;
  raw?: string;
  email: string;
  /** The create request itself was refused (400): the host or port is not acceptable. */
  invalidServer?: boolean;
  offline?: boolean;
}): FailureView {
  const raw = input.raw ?? '';
  const kind: Failure = input.offline
    ? 'offline'
    : input.invalidServer
      ? 'invalid_server'
      : classify(input.code ?? null, raw, input.email);
  const copy = t.failures[kind];
  const provider = appPasswordProvider(input.email);
  const hint = kind === 'app_password' && provider ? t.appPasswordHint[provider] : copy.hint;
  const detail = kind === 'unknown' || kind === 'invalid_server' ? ` (${raw})` : '';
  return { kind, title: copy.title, hint: `${hint}${raw ? detail : ''}`, action: actions[kind] };
}
