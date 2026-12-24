// The draft a reply, a reply to all or a forward starts from, built from the message (`mail.getMessage`),
// its body (`mail.getBody`) and its quote (`mailSend.getQuote`). The original is never shown in the editor (it
// is edited in a frame of its own, Quote.tsx): it travels as `quotedBody` (the text part) and `quotedBodyHtml`, a string the app never puts in its DOM. The
// HTML is the original's, sanitized by the server with its `cid:` images, when the quote came; else the text,
// escaped. Its inline images go with the message as parts of the original (`contentId`), the server fetching
// them; a forward also carries the original's files, a reply does not (as Gmail and Thunderbird do).
import type { CallResult, RouteById } from '@plimail/client';
import { formatDate } from '../../i18n/core.ts';
import { shownSnippet } from '../mail/format.ts';
import {
  addRecipients,
  type ComposeDraft,
  emptyDraft,
  type ForwardedFile,
  prefixSubject,
  type Recipient,
} from './draft.ts';
import { cq } from './extra.ts';
import { quoteImagesOf } from './quoteEdit.ts';

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward';
/** `forwardThread` forwards every mail of a conversation at once (forwardThreadDraft). */
export type ThreadForward = 'forwardThread';
export type Message = CallResult<RouteById<'mail.getMessage'>>;
export type Body = CallResult<RouteById<'mail.getBody'>>;
export type Quote = CallResult<RouteById<'mailSend.getQuote'>>;

type Address = { name: string; email: string };

const toRecipient = (a: Address): Recipient => ({ email: a.email, name: a.name || null });

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function dateLabel(iso: string | null): string {
  if (!iso) return '';
  return formatDate(iso, { dateStyle: 'long', timeStyle: 'short' });
}

function senderLabel(m: Message): string {
  if (m.from_name && m.from_email) return `${m.from_name} <${m.from_email}>`;
  return m.from_email ?? m.from_name ?? '';
}

function quote(m: Message, body: Body | undefined, mode: 'reply' | 'forward', original: Quote | undefined) {
  const text = (body?.text ?? shownSnippet(m.snippet)).replace(/\r\n/g, '\n').trimEnd();
  const shown = original?.html ?? escapeHtml(text).replace(/\n/g, '<br>');
  if (mode === 'reply') {
    const head = cq.replyHead(dateLabel(m.date), senderLabel(m));
    const quoted = text
      .split('\n')
      .map((l) => (l ? `> ${l}` : '>'))
      .join('\n');
    return {
      quotedBody: `\n\n${head}\n${quoted}`,
      quotedBodyHtml: `<br><div>${escapeHtml(head)}</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${shown}</blockquote>`,
    };
  }
  const to = (m.to_addresses ?? []).map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ');
  const lines = [
    cq.forwardTitle,
    cq.from(senderLabel(m)),
    cq.date(dateLabel(m.date)),
    cq.subject(m.subject ?? ''),
    cq.to(to),
  ];
  return {
    quotedBody: `\n\n${lines.join('\n')}\n\n${text}`,
    quotedBodyHtml: `<br><div>${lines.map(escapeHtml).join('<br>')}</div><br><div>${shown}</div>`,
  };
}

/** The inline images the quoted HTML shows, as parts of the original the server sends under their Content-ID. */
function inlineOf(m: Message, original: Quote | undefined): ForwardedFile[] {
  if (!original?.html) return [];
  return original.inline.map((i) => ({
    messageId: m.id,
    part: i.part,
    contentId: i.contentId,
    size: i.size,
  }));
}

/**
 * The starting draft. `own` are the user's addresses (accounts and aliases, lower case): a reply to all
 * leaves them out. `from` is the identity the reply goes out from.
 */
export function replyDraft(
  mode: Exclude<ComposeMode, 'new'>,
  m: Message,
  body: Body | undefined,
  own: ReadonlySet<string>,
  from: string,
  original?: Quote,
): ComposeDraft {
  const draft = emptyDraft(from);
  const inline = inlineOf(m, original);
  const images = quoteImagesOf(original?.html, body?.html);
  const quoteImages = Object.keys(images).length ? { quoteImages: images } : {};
  if (mode === 'forward') {
    const shownInline = new Set(inline.map((i) => i.part));
    return {
      ...draft,
      subject: prefixSubject('Fwd', m.subject),
      reply: {
        ...quote(m, body, 'forward', original),
        ...quoteImages,
        handled: { messageId: m.id, kind: 'forward' },
        // Every file the reading pane lists: an inline part it lists is one the HTML does not show (Apple
        // Mail's photos and PDFs), so it goes as a file too. One the quote shows goes inline only.
        forwardedAttachments: [
          ...inline,
          ...(body?.attachments ?? [])
            .filter((a) => !shownInline.has(a.part))
            .map((a) => ({ messageId: m.id, part: a.part, filename: a.filename, size: a.size })),
        ],
      },
    };
  }
  const notOwn = (a: Address) => !own.has(a.email.trim().toLowerCase());
  const replyTo = (m.reply_to ?? []).length
    ? (m.reply_to ?? [])
    : m.from_email
      ? [{ name: m.from_name ?? '', email: m.from_email }]
      : [];
  // Replying to one's own sent message goes to its recipients, not back to oneself.
  const primary = replyTo.filter(notOwn).length ? replyTo.filter(notOwn) : (m.to_addresses ?? []);
  let to = addRecipients([], primary.map(toRecipient));
  let cc: Recipient[] = [];
  if (mode === 'replyAll') {
    to = addRecipients(to, (m.to_addresses ?? []).filter(notOwn).map(toRecipient));
    const inTo = new Set(to.map((r) => r.email.toLowerCase()));
    cc = addRecipients(
      [],
      (m.cc_addresses ?? [])
        .filter(notOwn)
        .filter((a) => !inTo.has(a.email.toLowerCase()))
        .map(toRecipient),
    );
  }
  const references = [m.thread_references, m.message_id].filter(Boolean).join(' ').trim();
  return {
    ...draft,
    to,
    cc,
    subject: prefixSubject('Re', m.subject),
    reply: {
      ...(m.message_id ? { inReplyTo: m.message_id } : {}),
      ...(references ? { references } : {}),
      ...quote(m, body, 'reply', original),
      ...quoteImages,
      handled: { messageId: m.id, kind: mode },
      ...(inline.length ? { forwardedAttachments: inline } : {}),
    },
  };
}

/** A mail of the conversation being forwarded, with its body when it came. */
export type ThreadPart = { message: Message; body: Body | undefined };

/**
 * The draft that forwards a whole conversation: every mail quoted from the oldest to the newest, each under its own
 * header (De, Date, Objet, À), and the files of every mail attached, each as a part of its own mail.
 */
export function forwardThreadDraft(parts: ThreadPart[], from: string): ComposeDraft {
  const newest = parts[parts.length - 1];
  const draft = emptyDraft(from);
  if (!newest) return draft;
  const quoted = parts.map((p) => quote(p.message, p.body, 'forward', undefined));
  return {
    ...draft,
    subject: prefixSubject('Fwd', newest.message.subject),
    reply: {
      quotedBody: quoted.map((q) => q.quotedBody).join(''),
      quotedBodyHtml: quoted.map((q) => q.quotedBodyHtml).join(''),
      handled: { messageId: newest.message.id, kind: 'forward' },
      forwardedAttachments: parts.flatMap((p) =>
        (p.body?.attachments ?? []).map((a) => ({
          messageId: p.message.id,
          part: a.part,
          filename: a.filename,
          size: a.size,
        })),
      ),
    },
  };
}
