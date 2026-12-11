// A .eml as the frame's markup: the header lines, then the body (the HTML part sanitized, else the text part),
// then the names of the attachments. Parsed with postal-mime, which decodes the charsets each header declares.
import { escapeHtml } from './decode.ts';
import { sanitizePreviewHtml } from './sanitize.ts';

type Addr = { name?: string; address?: string; group?: Addr[] };

function addresses(list: Addr[] | undefined): string {
  const flat = (list ?? []).flatMap((a) => (a.group ? a.group : [a]));
  return flat
    .map((a) => (a.name && a.address ? `${a.name} <${a.address}>` : (a.address ?? a.name ?? '')))
    .filter(Boolean)
    .join(', ');
}

const INLINE_IMAGE = /^image\/(png|jpe?g|gif|webp)$/i;
const MAX_INLINE = 2 * 1024 * 1024;

function base64(buf: ArrayBuffer | Uint8Array | string): string {
  if (typeof buf === 'string') return '';
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export type EmlLabels = {
  from: string;
  to: string;
  cc: string;
  date: string;
  subject: string;
  attachments: string;
};

export async function emlMarkup(bytes: Uint8Array, labels: EmlLabels): Promise<string> {
  const PostalMime = (await import('postal-mime')).default;
  const mail = await PostalMime.parse(bytes);
  const rows: [string, string][] = [
    // A subject may come decomposed (e + U+0301): shown and searched as one letter.
    [labels.subject, (mail.subject ?? '').normalize('NFC')],
    [labels.from, addresses(mail.from ? [mail.from as Addr] : [])],
    [labels.to, addresses(mail.to as Addr[] | undefined)],
    [labels.cc, addresses(mail.cc as Addr[] | undefined)],
    [labels.date, mail.date ? new Date(mail.date).toLocaleString() : ''],
  ];
  const head = rows
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><th scope="row">${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`)
    .join('');
  let body: string;
  if (mail.html) {
    let html = mail.html;
    for (const a of mail.attachments ?? []) {
      const cid = a.contentId?.replace(/^<|>$/g, '');
      const size = typeof a.content === 'string' ? 0 : a.content.byteLength;
      if (!cid || !INLINE_IMAGE.test(a.mimeType) || size === 0 || size > MAX_INLINE) continue;
      html = html.split(`cid:${cid}`).join(`data:${a.mimeType.toLowerCase()};base64,${base64(a.content)}`);
    }
    body = sanitizePreviewHtml(html);
  } else {
    body = `<pre>${escapeHtml(mail.text ?? '')}</pre>`;
  }
  const files = (mail.attachments ?? []).filter((a) => a.filename);
  const list = files.length
    ? `<p class="eml-files"><strong>${escapeHtml(labels.attachments)}</strong> ${files.map((a) => escapeHtml(a.filename ?? '')).join(', ')}</p>`
    : '';
  return `<table class="eml-head"><tbody>${head}</tbody></table><hr>${body}${list}`;
}
