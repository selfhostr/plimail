// Where to get the password of the providers that refuse the usual one, one step per line. Found by the domain of the
// address, or by who hosts it (a company's domain at Google). Microsoft is not here: it takes no password at all
// (settings/accounts/MicrosoftSignIn.tsx).
import { t } from '../strings.ts';

export type HelpProvider = 'google' | 'icloud' | 'proton' | 'yahoo';

const domains: [HelpProvider, RegExp][] = [
  ['google', /^(gmail|googlemail)\.com$/],
  ['icloud', /^(icloud|me|mac)\.com$/],
  ['proton', /^(proton\.me|protonmail\.(com|ch)|pm\.me)$/],
  ['yahoo', /^(yahoo\.[a-z.]+|ymail\.com)$/],
];

/** `host`: what `accounts.autodiscover` says of the address. */
export function helpProviderOf(email: string, host?: string | null): HelpProvider | null {
  if (host === 'google') return 'google';
  const domain = email.split('@')[1]?.trim().toLowerCase() ?? '';
  return domains.find(([, re]) => re.test(domain))?.[0] ?? null;
}

/** Proton's is the one its Bridge shows; the others call theirs an app password. */
export const takesAppPassword = (p: HelpProvider) => p !== 'proton';

/** Says when a port and its security do not go together (993 is SSL, 143 is STARTTLS), else null. */
export function portHint(kind: 'imap' | 'smtp', port: string, security: 'SSL' | 'STARTTLS'): string | null {
  const n = port.trim();
  if (kind === 'imap') {
    if (n === '143' && security === 'SSL') return t.portHint.sslOn143;
    if (n === '993' && security === 'STARTTLS') return t.portHint.starttlsOn993;
  } else {
    if (n === '587' && security === 'SSL') return t.portHint.smtpSslOn587;
    if (n === '465' && security === 'STARTTLS') return t.portHint.smtpStarttlsOn465;
  }
  return null;
}
