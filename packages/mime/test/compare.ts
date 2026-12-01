// What the differential compares, reduced to the fields a reader sees, so that the old and the new
// pipeline can be put side by side without caring about byte-level differences in the HTML.
import { readdirSync, readFileSync } from 'node:fs';
import { type DefaultTreeAdapterMap, parse } from 'parse5';
import { parseMessage } from '../src/parse/index.ts';
import { sanitizeEmail } from '../src/sanitize/index.ts';

export const corpusDir = new URL('./corpus/', import.meta.url);
export const corpusFiles = readdirSync(corpusDir)
  .filter((f) => f.endsWith('.eml'))
  .sort();
export const readCorpus = (file: string) => new Uint8Array(readFileSync(new URL(file, corpusDir)));

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['node'];

export interface Addr {
  name: string;
  email: string;
}

export interface AttachmentRow {
  part: string;
  filename: string | null;
  type: string | null;
  size: number | null;
  disposition: string | null;
}

/** What the old backend made of one message (oldReference.mjs). */
export interface OldResult {
  subject?: string;
  from?: Addr[];
  to?: Addr[];
  cc?: Addr[];
  date?: string | null;
  text?: string | null;
  html?: string | null;
  sanitized?: string | null;
  attachments?: AttachmentRow[];
  error?: string;
}

/** One message as the comparison sees it. */
export interface View {
  subject: string;
  from: string;
  to: string;
  cc: string;
  date: string;
  text: string;
  attachments: string;
  attachmentSizes: AttachmentRow[];
  'html.tags': string;
  'html.attrs': string;
  'html.urls': string;
  'html.text': string;
}

export type Field = keyof View;
export const FIELDS: Field[] = [
  'subject',
  'from',
  'to',
  'cc',
  'date',
  'text',
  'attachments',
  'attachmentSizes',
  'html.tags',
  'html.attrs',
  'html.urls',
  'html.text',
];

const ws = (s: string | null | undefined) => (s ?? '').replace(/\0/g, '').replace(/\s+/g, ' ').trim();
const addrList = (list: Addr[] | undefined) =>
  (list ?? []).map((a) => `${ws(a.name)} <${a.email.toLowerCase()}>`).join(', ');

function* elements(node: Node): Generator<Element> {
  if ('tagName' in node) yield node;
  for (const child of 'childNodes' in node ? node.childNodes : []) yield* elements(child);
  if ('content' in node && node.content) yield* elements(node.content as Node);
}

function textOf(node: Node): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value;
  if ('tagName' in node && node.tagName === 'style') return '';
  return 'childNodes' in node ? node.childNodes.map(textOf).join(' ') : '';
}

// An inline image is a cid: reference in one pipeline and the data: URI it became in the other.
function urlKey(url: string): string {
  const u = url.trim();
  if (/^cid:/i.test(u) || /^data:image\/[a-z+.-]+;base64,/i.test(u)) return '<inline image>';
  if (/^data:/i.test(u)) return `${u.slice(0, 40)}...`;
  return u;
}

const URL_ATTRS = new Set(['href', 'src', 'background', 'srcset']);
// parse5 adds these to any fragment; they say nothing about what the sanitizer kept.
const IMPLIED = new Set(['html', 'head', 'body']);

function htmlView(html: string | null | undefined) {
  if (!html) return { tags: '', attrs: '', urls: '', text: '' };
  const tags = new Set<string>();
  const attrs = new Set<string>();
  const urls = new Set<string>();
  const doc = parse(html);
  for (const el of elements(doc)) {
    if (!IMPLIED.has(el.tagName)) tags.add(el.tagName);
    for (const { name, value } of el.attrs) {
      attrs.add(`${el.tagName}[${name}]`);
      if (!URL_ATTRS.has(name)) continue;
      const list = name === 'srcset' ? value.split(/\s*,\s*/).map((c) => c.split(/\s+/)[0] ?? '') : [value];
      for (const v of list) urls.add(`${el.tagName}[${name}]=${urlKey(v)}`);
    }
  }
  const sorted = (s: Set<string>) => [...s].sort().join(' ');
  return { tags: sorted(tags), attrs: sorted(attrs), urls: sorted(urls), text: ws(textOf(doc)) };
}

const attachmentKey = (a: AttachmentRow) =>
  `${a.part} ${JSON.stringify(a.filename)} ${(a.type ?? '').toLowerCase()} ${a.disposition ?? '-'}`;

function view(input: {
  subject: string;
  from: Addr[];
  to: Addr[];
  cc: Addr[];
  date: string | null;
  text: string | null;
  sanitized: string | null;
  attachments: AttachmentRow[];
}): View {
  const h = htmlView(input.sanitized);
  return {
    subject: input.subject,
    from: addrList(input.from),
    to: addrList(input.to),
    cc: addrList(input.cc),
    date: input.date ?? 'none',
    text: ws(input.text),
    attachments: input.attachments.map(attachmentKey).join('; '),
    attachmentSizes: input.attachments,
    'html.tags': h.tags,
    'html.attrs': h.attrs,
    'html.urls': h.urls,
    'html.text': h.text,
  };
}

export function oldView(old: OldResult): View {
  return view({
    subject: old.subject ?? '',
    from: old.from ?? [],
    to: old.to ?? [],
    cc: old.cc ?? [],
    date: old.date ?? null,
    text: old.text ?? null,
    sanitized: old.sanitized || null,
    attachments: old.attachments ?? [],
  });
}

const CID_REF = /["'(]\s*cid:([^"'\s)<>]+)/gi;

export interface NewResult {
  view: View;
  sanitized: string | null;
}

/** The new pipeline: parse, then sanitize, as the body route stores it. */
export async function newResult(raw: Uint8Array): Promise<NewResult> {
  const parsed = await parseMessage(raw);
  const h = parsed.headers;
  const sanitized = parsed.html ? sanitizeEmail(parsed.html, { onWarning: () => {} }) : null;
  // The reader shows a referenced inline image in the body, not in the attachment list.
  const referenced = new Set(
    [...(parsed.html ?? '').matchAll(CID_REF)].map((m) => (m[1] ?? '').toLowerCase()),
  );
  const attachments = parsed.attachments
    .filter((a) => !(a.contentId && referenced.has(a.contentId.toLowerCase())))
    .map((a) => ({
      part: a.partId,
      filename: a.filename,
      type: a.contentType,
      size: a.size,
      disposition: a.disposition,
    }));
  const first = h.from[0];
  return {
    sanitized,
    view: view({
      subject: h.subject,
      // The sync row names a sender without a display name after the local part of the address.
      from: first ? [{ name: first.name || first.email.split('@')[0] || '', email: first.email }] : [],
      to: h.to,
      cc: h.cc,
      date: h.date,
      text: parsed.text,
      sanitized,
      attachments,
    }),
  };
}

// The old size is the part's encoded size from BODYSTRUCTURE, the new one its decoded size: base64
// grows a part by 4/3 plus line breaks. Anything further apart is a different part.
function sizesAgree(oldSize: number | null, newSize: number | null): boolean {
  if (oldSize === null || newSize === null) return oldSize === newSize;
  if (Math.abs(oldSize - newSize) <= 8) return true;
  const ratio = oldSize / Math.max(newSize, 1);
  return ratio >= 0.95 && ratio <= 1.45;
}

/** The fields where old and new disagree. */
export function differences(a: View, b: View): Field[] {
  return FIELDS.filter((f) => {
    if (f === 'attachmentSizes') {
      if (a.attachments !== b.attachments) return false; // reported as `attachments`
      return a.attachmentSizes.some((x, i) => !sizesAgree(x.size, b.attachmentSizes[i]?.size ?? null));
    }
    return a[f] !== b[f];
  });
}
