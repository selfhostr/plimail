// Where a text or a voice goes, as the people it comes from are told.
import { validateHostLiteral } from '../accounts/hosts.ts';

export type Where = { label: string; local: boolean };

/** The host of an address, when it is one of the internet: a name of the operator's own network is not given out. */
export function publicHost(baseUrl: string): string | null {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
  return /[.:]/.test(host) && validateHostLiteral(host) === null ? host : null;
}

/** The names of a protocol anyone can speak: the host says who gets the text, the name does not. */
const SPOKEN_BY_MANY = new Set(['openai-compatible', 'ollama']);

export function whereOf(p: { id: string; label: string; local: boolean }, baseUrl: string): Where {
  const host = !p.local && SPOKEN_BY_MANY.has(p.id) ? publicHost(baseUrl) : null;
  return { label: host ?? p.label, local: p.local };
}
