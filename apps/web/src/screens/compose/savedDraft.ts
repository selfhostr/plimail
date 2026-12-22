// A draft of the Drafts folder, reopened in Écrire. Its stored copy is replaced by the next save and
// deleted once the message is sent, so nothing may still point into it afterwards:
// - its files are downloaded and carried as the composer's own (the draft route takes no forwarded parts);
// - its pictures already come back as `data:` images (`mail.getBody` resolves `cid:`), and the remote ones
//   it shows through this server's proxy get their original address back.
// Its text already holds the signature and the quote it was saved with: both stay in the editor, and the
// server is asked for no second signature.
import { INLINE_IMAGE_PATH } from '../../app/bodyRequest.ts';
import { type Attachment, type ComposeDraft, emptyDraft, type Recipient } from './draft.ts';
import type { Body, Message } from './reply.ts';

type Address = { name: string; email: string };

const toRecipients = (list: readonly Address[] | null | undefined): Recipient[] =>
  (list ?? []).filter((a) => a.email).map((a) => ({ email: a.email, name: a.name || null }));

const PROXY = /^\/api\/mail\/messages\/[^/]+\/image\?u=([^&]+)/;

/**
 * `img` sources that point into the draft become what the sender wrote. The HTML is never in the page.
 * A picture addressed `/api/mail/inline/` (the reading side's form of a body, which a draft does not ask for)
 * is dropped: sent, it would be a broken image for the recipient.
 */
export function restoreImageSources(html: string): string {
  if (!html.includes('/image?u=') && !INLINE_IMAGE_PATH.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const img of doc.body.querySelectorAll('img[src]')) {
    if (INLINE_IMAGE_PATH.test(img.getAttribute('src') ?? '')) {
      img.remove();
      continue;
    }
    const m = PROXY.exec(img.getAttribute('src') ?? '');
    if (!m) continue;
    let original = '';
    try {
      original = decodeURIComponent(m[1] ?? '');
    } catch {
      // left empty: the picture is dropped below
    }
    if (/^https?:\/\//i.test(original)) img.setAttribute('src', original);
    else img.remove();
  }
  return doc.body.innerHTML;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function savedDraftOf(
  m: Message,
  body: Body | undefined,
  from: string,
  attachments: Attachment[],
): ComposeDraft {
  const html = body?.html
    ? restoreImageSources(body.html)
    : (body?.text ?? '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((l) => `<p>${escapeHtml(l)}</p>`)
        .join('');
  return {
    ...emptyDraft(from),
    to: toRecipients(m.to_addresses),
    cc: toRecipients(m.cc_addresses),
    bcc: toRecipients(body?.bccAddresses),
    subject: m.subject ?? '',
    html,
    text: body?.text ?? '',
    attachments,
    reply:
      m.in_reply_to || m.thread_references
        ? {
            ...(m.in_reply_to ? { inReplyTo: m.in_reply_to } : {}),
            ...(m.thread_references ? { references: m.thread_references } : {}),
          }
        : null,
    pointer: { uid: Number(m.uid), folder: m.folder, accountId: m.account_id },
    signature: 'inText',
    priority: 'normal',
    readReceipt: false,
  };
}
