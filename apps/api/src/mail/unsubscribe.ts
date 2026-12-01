// Unsubscribing from a mailing list (specs/api/mail-actions.md#mailunsubscribe).
//
// The `List-Unsubscribe` header (MIME words decoded) lists the ways out between angle brackets; the
// first https link and the first mailto are used. When `List-Unsubscribe-Post` says
// `List-Unsubscribe=One-Click` (RFC 8058) and there is an https link, the server POSTs
// `List-Unsubscribe=One-Click` to it through the outbound guard (outbound.ts: public addresses only,
// checked on every hop, 10 s in all). A 2xx answer is done; anything else, and any failure, falls back
// to giving the link or the mailto to the frontend, which opens it.
import { parseHeadersOnly } from '@plimail/mime';
import { parseListUnsubscribe } from './folders.ts';
import { checkedAddress, guardedFetch, type Outbound, OutboundError } from './outbound.ts';

export const UNSUBSCRIBE_TIMEOUT_MS = 10_000;

/** A header value as stored, MIME encoded-words decoded by the mime package. */
function decodeHeader(name: string, value: string): string {
  const parsed = parseHeadersOnly(new TextEncoder().encode(`${name}: ${value}\r\n\r\n`));
  return (name === 'List-Unsubscribe' ? parsed.listUnsubscribe : parsed.listUnsubscribePost) ?? value;
}

export type UnsubscribeOutcome =
  | { kind: 'error'; error: string }
  | { kind: 'one-click' }
  | { kind: 'fallback'; url: string | null; mailto: string | null };

export async function unsubscribe(
  outbound: Outbound,
  header: string,
  postHeader: string | null,
  onWarning: (what: string) => void = () => {},
): Promise<UnsubscribeOutcome> {
  const { url, mailto } = parseListUnsubscribe(decodeHeader('List-Unsubscribe', header));
  const oneClick =
    !!postHeader && /List-Unsubscribe=One-Click/i.test(decodeHeader('List-Unsubscribe-Post', postHeader));
  if (oneClick && url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { kind: 'error', error: 'Invalid unsubscribe URL' };
    }
    // A quick refusal for a link that names a private host; the POST checks every hop again.
    try {
      await checkedAddress(parsed, outbound.resolve);
    } catch (err) {
      if (err instanceof OutboundError && err.reason === 'blocked') {
        return { kind: 'error', error: 'Unsubscribe URL not allowed' };
      }
    }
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
      });
      res.cancel();
      if (res.status >= 200 && res.status < 300) return { kind: 'one-click' };
      onWarning(`one-click unsubscribe answered ${res.status}`);
    } catch (err) {
      onWarning(`one-click unsubscribe failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { kind: 'fallback', url, mailto };
}
