// `mailSend.getQuote` (specs/api/mail-send.md): the original of a reply or a forward as the composer quotes
// it. The stored body is no use here: its inline images were turned into data: URIs for the reading pane. The
// source is read again from the mail server (BODY.PEEK, nothing marked read) so the quote keeps its `cid:`
// references, and the inline images they name are listed for the send to fetch with their own Content-ID.
import { parseMessage, sanitizeEmail, withoutDarkScheme } from '@plimail/mime';
import { SendError } from '@plimail/smtp';
import { referencedCids } from '../mail/body.ts';
import { oneRawFetchAtATime, refOf, type SendServices } from './sending.ts';

export type QuotedImage = { part: string; contentId: string; type: string; size: number };
export type Quote = { html: string | null; inline: QuotedImage[] };

/** The pictures a reader shows inline; anything else named by `cid:` is left to the send to drop. */
const INLINE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;

const cidKey = (cid: string) => {
  let out = cid.trim().replace(/^<|>$/g, '');
  try {
    out = decodeURIComponent(out);
  } catch {
    // kept as written
  }
  return out.toLowerCase();
};

export async function quoteOf(svc: SendServices, userId: string, id: string): Promise<Quote> {
  const row = await svc.store.message(userId, id);
  if (!row) throw new SendError(404, 'Message not found');
  const raw = await oneRawFetchAtATime(userId, () =>
    svc.mailbox.fetchRaw(refOf(row)).catch(() => {
      throw new SendError(502, 'Could not fetch the message');
    }),
  );
  if (!raw?.length) throw new SendError(502, 'Could not fetch the message');
  const parsed = await parseMessage(raw);
  if (!parsed.html) return { html: null, inline: [] };
  const html = withoutDarkScheme(sanitizeEmail(parsed.html, { onWarning: () => {} }));
  const shown = referencedCids(html);
  const seen = new Set<string>();
  const inline: QuotedImage[] = [];
  for (const a of parsed.attachments) {
    if (!a.partId || !a.contentId || !INLINE_TYPES.test(a.contentType)) continue;
    const key = cidKey(a.contentId);
    if (!shown.has(key) || seen.has(key)) continue;
    seen.add(key);
    inline.push({ part: a.partId, contentId: a.contentId, type: a.contentType.toLowerCase(), size: a.size });
  }
  return { html, inline };
}
