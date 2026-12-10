// The draft a reply, a reply to all or a forward starts from, built from the message (`mail.getMessage`)
// and its body (`mail.getBody`). The original is never shown in the editor: it travels as `quotedBody`
// and `quotedBodyHtml`, built here from the text part, escaped, so no mail HTML reaches the app's DOM.
import type { CallResult, RouteById } from '@plimail/client';
import { formatDate } from '../../i18n/core.ts';
import { addRecipients, type ComposeDraft, emptyDraft, prefixSubject, type Recipient } from './draft.ts';
import { cq } from './extra.ts';

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward';
export type Message = CallResult<RouteById<'mail.getMessage'>>;
export type Body = CallResult<RouteById<'mail.getBody'>>;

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

function quote(m: Message, body: Body | undefined, mode: 'reply' | 'forward') {
  const text = (body?.text ?? m.snippet ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (mode === 'reply') {
    const head = cq.replyHead(dateLabel(m.date), senderLabel(m));
    const quoted = text
      .split('\n')
      .map((l) => (l ? `> ${l}` : '>'))
      .join('\n');
    return {
      quotedBody: `\n\n${head}\n${quoted}`,
      quotedBodyHtml: `<br><div>${escapeHtml(head)}</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${escapeHtml(text).replace(/\n/g, '<br>')}</blockquote>`,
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
    quotedBodyHtml: `<br><div>${lines.map(escapeHtml).join('<br>')}</div><br><div>${escapeHtml(text).replace(/\n/g, '<br>')}</div>`,
  };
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
): ComposeDraft {
  const draft = emptyDraft(from);
  if (mode === 'forward') {
    return {
      ...draft,
      subject: prefixSubject('Fwd', m.subject),
      reply: {
        ...quote(m, body, 'forward'),
        forwardedAttachments: (body?.attachments ?? [])
          .filter((a) => a.disposition !== 'inline')
          .map((a) => ({ messageId: m.id, part: a.part, filename: a.filename, size: a.size })),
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
      ...quote(m, body, 'reply'),
    },
  };
}
