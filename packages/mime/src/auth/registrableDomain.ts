// The registrable domain (organisational domain) of a host, by the Public Suffix List. Shared by the sender
// favicon and by the check of who stamped an Authentication-Results header.
import { domainToASCII } from 'node:url';
import { ICANN_PUBLIC_SUFFIXES } from './publicSuffixList.ts';

type SuffixRules = { rules: Set<string>; exceptions: Set<string> };

let suffixRules: SuffixRules | null = null;

/** The list's rules in ASCII (IDNA), read once. */
function rulesOf(): SuffixRules {
  if (suffixRules) return suffixRules;
  const rules = new Set<string>();
  const exceptions = new Set<string>();
  for (const line of ICANN_PUBLIC_SUFFIXES.split('\n')) {
    const exception = line.startsWith('!');
    const wildcard = line.startsWith('*.');
    const name = line.slice(exception ? 1 : wildcard ? 2 : 0);
    const ascii = domainToASCII(name).toLowerCase();
    if (!ascii) continue;
    if (exception) exceptions.add(ascii);
    else rules.add(wildcard ? `*.${ascii}` : ascii);
  }
  suffixRules = { rules, exceptions };
  return suffixRules;
}

/**
 * The registrable domain (public suffix plus one label) of a normalized domain, by the Public Suffix List
 * algorithm on its ICANN section (longest rule wins, an exception rule beats a wildcard, an unlisted TLD is
 * a one-label suffix). Null when the domain is itself a public suffix.
 */
export function registrableDomain(domain: string): string | null {
  const { rules, exceptions } = rulesOf();
  const labels = domain.split('.');
  let suffixLength = 1;
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    if (exceptions.has(candidate)) {
      suffixLength = labels.length - i - 1;
      break;
    }
    const rest = labels.slice(i + 1).join('.');
    if (rules.has(candidate) || (rest && rules.has(`*.${rest}`))) {
      suffixLength = labels.length - i;
      break;
    }
  }
  if (labels.length <= suffixLength) return null;
  return labels.slice(-(suffixLength + 1)).join('.');
}

