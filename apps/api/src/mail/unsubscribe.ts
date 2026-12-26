// Unsubscribing from a mailing list (specs/api/mail-actions.md#mailunsubscribe).
//
// The `List-Unsubscribe` header (MIME words decoded) lists the ways out between angle brackets; the
// first https link and the first mailto are used. When `List-Unsubscribe-Post` says
// `List-Unsubscribe=One-Click` (RFC 8058), there is an https link and the mail allows it (`mayPost`), the
// server POSTs `List-Unsubscribe=One-Click` to it, once, through the outbound guard (outbound.ts: public
// addresses only, the socket pinned to the checked one, 10 s in all). No redirect is followed and the
// body of the answer is never read. Only a 2xx answer is done; anything else gives the link or the
// mailto to the person, who opens it.
import { boundHeaderBlock, parseHeadersOnly } from '@plimail/mime';
import { parseListUnsubscribe } from './folders.ts';
import { guardedFetch, type Outbound, OutboundError } from './outbound.ts';

export const UNSUBSCRIBE_TIMEOUT_MS = 10_000;
export const MAX_UNSUBSCRIBE_URL = 2000;

/** A header value as stored, MIME encoded-words decoded by the mime package. */
function decodeHeader(name: string, value: string): string {
  const parsed = parseHeadersOnly(new TextEncoder().encode(`${name}: ${value}\r\n\r\n`));
  return (name === 'List-Unsubscribe' ? parsed.listUnsubscribe : parsed.listUnsubscribePost) ?? value;
}

/**
 * Whether a DKIM signature of the mail names both unsubscribe headers in its `h=` tag, as RFC 8058 asks
 * before a one-click request. The signature itself is not verified here: that is the receiving server's
 * work, and a failure it reported stops the request on its own.
 */
export function dkimCoversUnsubscribe(headerBlock: Uint8Array): boolean {
  const text = new TextDecoder().decode(boundHeaderBlock(headerBlock)).replace(/\r?\n[ \t]+/g, ' ');
  return text.split(/\r?\n/).some((line) => {
    const value = /^dkim-signature[ \t]*:(.*)$/i.exec(line)?.[1];
    const signed = /(?:^|;)\s*h\s*=([^;]*)/.exec(value ?? '')?.[1];
    const names = new Set(signed?.split(':').map((n) => n.trim().toLowerCase()));
    return names.has('list-unsubscribe') && names.has('list-unsubscribe-post');
  });
}

export type Way = 'one-click' | 'page' | 'mail' | 'none';

/**
 * What unsubscribing from a mail would do, from its headers alone: nothing is asked of anybody. A mail the server
 * reported as forged has no way out (answering it would say the address exists); an `http` link is never offered.
 */
export function wayOut(
  header: string,
  postHeader: string | null,
  forged: boolean,
): { method: Way; site: string | null } {
  if (forged) return { method: 'none', site: null };
  const { url, mailto } = parseListUnsubscribe(decodeHeader('List-Unsubscribe', header));
  const link = url && url.length <= MAX_UNSUBSCRIBE_URL && URL.canParse(url) ? new URL(url) : null;
  if (link?.protocol === 'https:') {
    return { method: isOneClick(postHeader) ? 'one-click' : 'page', site: link.hostname };
  }
  return { method: mailto ? 'mail' : 'none', site: null };
}

const isOneClick = (postHeader: string | null) =>
  !!postHeader && /List-Unsubscribe=One-Click/i.test(decodeHeader('List-Unsubscribe-Post', postHeader));

export type UnsubscribeOutcome =
  | { kind: 'error'; error: string }
  | { kind: 'one-click' }
  | { kind: 'fallback'; url: string | null; mailto: string | null; failed: boolean };

export type UnsubscribeOptions = {
  /** Asked only when a one-click request is possible: false leaves the link to the person. */
  mayPost?: () => Promise<boolean>;
  onWarning?: (what: string) => void;
};

export async function unsubscribe(
  outbound: Outbound,
  header: string,
  postHeader: string | null,
  { mayPost = async () => true, onWarning = () => {} }: UnsubscribeOptions = {},
): Promise<UnsubscribeOutcome> {
  const { url, mailto } = parseListUnsubscribe(decodeHeader('List-Unsubscribe', header));
  if (!isOneClick(postHeader) || !url || !(await mayPost()))
    return { kind: 'fallback', url, mailto, failed: false };
  const failed = { kind: 'fallback' as const, url, mailto, failed: true };
  if (!URL.canParse(url)) return { kind: 'error', error: 'Invalid unsubscribe URL' };
  if (url.length > MAX_UNSUBSCRIBE_URL) return failed;
  try {
    const res = await guardedFetch(outbound, url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Plimail/1.0',
      },
      body: 'List-Unsubscribe=One-Click',
      headersTimeoutMs: UNSUBSCRIBE_TIMEOUT_MS,
      timeoutMs: UNSUBSCRIBE_TIMEOUT_MS,
      followRedirects: false,
    });
    res.cancel();
    if (res.status >= 200 && res.status < 300) return { kind: 'one-click' };
    onWarning(`one-click unsubscribe answered ${res.status}`);
  } catch (err) {
    onWarning(`one-click unsubscribe failed: ${err instanceof Error ? err.message : String(err)}`);
    // A link to a private host is offered to nobody; the mailto, when there is one, still is.
    if (err instanceof OutboundError && err.reason === 'blocked') {
      return mailto
        ? { kind: 'fallback', url: null, mailto, failed: true }
        : { kind: 'error', error: 'Unsubscribe URL not allowed' };
    }
  }
  return failed;
}
