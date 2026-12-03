// Plain-language help for the providers whose setup trips people up: where to enable IMAP, which password to
// use, which settings to type. Matched on the domain of the address; everything else gets no help block.
import { t } from '../strings.ts';

export type HelpProvider = 'google' | 'microsoft' | 'icloud' | 'proton' | 'yahoo';

const domains: [HelpProvider, RegExp][] = [
  ['google', /^(gmail|googlemail)\.com$/],
  ['microsoft', /^(outlook|hotmail|live|msn)\.[a-z.]+$/],
  ['icloud', /^(icloud|me|mac)\.com$/],
  ['proton', /^(proton\.me|protonmail\.(com|ch)|pm\.me)$/],
  ['yahoo', /^(yahoo\.[a-z.]+|ymail\.com)$/],
];

export function helpProviderOf(email: string): HelpProvider | null {
  const domain = email.split('@')[1]?.trim().toLowerCase() ?? '';
  return domains.find(([, re]) => re.test(domain))?.[0] ?? null;
}

export type ProviderHelpContent = {
  name: string;
  intro: string;
  links: readonly (readonly [label: string, href: string])[];
};

export const providerHelpOf = (email: string): ProviderHelpContent | null => {
  const p = helpProviderOf(email);
  return p ? t.providerHelp[p] : null;
};

/** Says when a port and its security do not go together (993 is SSL, 143 is STARTTLS), else null. */
export function portHint(
  kind: 'imap' | 'smtp',
  port: string,
  security: 'SSL' | 'STARTTLS',
): string | null {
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
