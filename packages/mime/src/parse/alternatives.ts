// RFC 2046 5.1.4: the parts of a multipart/alternative are versions of the same content, the last one the
// reader can show being the preferred one. postal-mime groups the text parts under their closest
// alternative and then joins every group, so an alternative nested in another (or two plain versions
// side by side) shows up as two bodies one above the other. This rewrites the message before it is parsed
// so that each alternative keeps only the version it chose: the plain text of the last version that has
// plain text, the HTML of the last version that has HTML. The other versions' text parts are dropped, and
// an alternative nested in another becomes a multipart/mixed so that what it kept is grouped under the
// outer one. Nothing but body text is dropped: images and attachments stay where they were.
import { readHeaders } from './headers.ts';
import { bodyOf, paramBoundary, splitMultipart } from './parts.ts';

type Kind = 'plain' | 'html';

interface Node {
  raw: Uint8Array;
  /** Byte length of the headers and the blank line after them. */
  bodyStart: number;
  subtype: string | null;
  boundary: string | null;
  children: Node[];
  /** Body text, as postal-mime reads it: an inline text/plain or text/html part. */
  kind: Kind | null;
  /** The message an inline message/rfc822 part carries: postal-mime parses it as a message of its own. */
  message: Node | null;
}

const MAX_DEPTH = 50;
const dec = new TextDecoder('latin1');

function read(raw: Uint8Array, depth: number): Node {
  const h = readHeaders(raw);
  const ct = (h.get('content-type') ?? 'text/plain').trim();
  const type = (ct.split(';')[0] ?? '').trim().toLowerCase();
  const body = bodyOf(raw);
  const node: Node = {
    raw,
    bodyStart: raw.length - body.length,
    subtype: null,
    boundary: null,
    children: [],
    kind: null,
    message: null,
  };
  const boundary = type.startsWith('multipart/') ? paramBoundary(ct) : null;
  if (boundary && depth < MAX_DEPTH) {
    node.subtype = type.slice('multipart/'.length);
    node.boundary = boundary;
    node.children = splitMultipart(body, boundary).parts.map((c) => read(c, depth + 1));
    return node;
  }
  const disposition = h.get('content-disposition')?.split(';')[0]?.trim().toLowerCase();
  if ((type === 'text/plain' || type === 'text/html') && disposition !== 'attachment') {
    node.kind = type === 'text/plain' ? 'plain' : 'html';
  }
  const cte = h.get('content-transfer-encoding')?.trim().toLowerCase();
  if (type === 'message/rfc822' && cte !== 'base64' && cte !== 'quoted-printable' && depth < MAX_DEPTH) {
    node.message = read(body, depth + 1);
  }
  return node;
}

/** Adds to `keep` the body text parts `node` shows for the given kinds. */
function choose(node: Node, kinds: readonly Kind[], keep: Set<Node>): void {
  if (node.kind) {
    if (kinds.includes(node.kind)) keep.add(node);
    return;
  }
  if (node.subtype !== 'alternative') {
    for (const child of node.children) choose(child, kinds, keep);
    return;
  }
  for (const kind of kinds) {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const found = new Set<Node>();
      choose(node.children[i] as Node, [kind], found);
      if (found.size === 0) continue;
      for (const n of found) keep.add(n);
      break;
    }
  }
}

/** Each message (the outer one and every inline message/rfc822) chooses its own body. */
function chooseAll(message: Node, keep: Set<Node>): void {
  choose(message, ['plain', 'html'], keep);
  const visit = (n: Node) => {
    if (n.message) chooseAll(n.message, keep);
    n.children.forEach(visit);
  };
  visit(message);
}

function needsRewrite(n: Node, keep: Set<Node>, inAlternative: boolean): boolean {
  if (n.kind) return !keep.has(n);
  if (n.message) return needsRewrite(n.message, keep, false);
  if (n.subtype === 'alternative' && inAlternative) return true;
  const inner = inAlternative || n.subtype === 'alternative';
  return n.children.some((c) => needsRewrite(c, keep, inner));
}

const enc = new TextEncoder();

function write(n: Node, keep: Set<Node>, inAlternative: boolean, out: Uint8Array[]): void {
  if (n.message) {
    out.push(n.raw.subarray(0, n.bodyStart));
    write(n.message, keep, false, out);
    return;
  }
  if (!n.boundary) {
    out.push(n.raw);
    return;
  }
  let head = n.raw.subarray(0, n.bodyStart);
  if (n.subtype === 'alternative' && inAlternative) {
    const text = dec
      .decode(head)
      .replace(/(^|\n)(content-type:[ \t]*(?:\r?\n[ \t]+)?)multipart\/alternative/i, '$1$2multipart/mixed');
    head = Uint8Array.from(text, (c) => c.charCodeAt(0));
  }
  out.push(head);
  const inner = inAlternative || n.subtype === 'alternative';
  for (const child of n.children) {
    if (child.kind && !keep.has(child)) continue;
    out.push(enc.encode(`--${n.boundary}\r\n`));
    write(child, keep, inner, out);
    out.push(enc.encode('\r\n'));
  }
  out.push(enc.encode(`--${n.boundary}--\r\n`));
}

/** The message with each multipart/alternative reduced to the versions it shows; `raw` itself when there is nothing to drop. */
export function keepChosenAlternatives(raw: Uint8Array): Uint8Array {
  const root = read(raw, 0);
  const keep = new Set<Node>();
  chooseAll(root, keep);
  if (!needsRewrite(root, keep, false)) return raw;
  const out: Uint8Array[] = [];
  write(root, keep, false, out);
  const size = out.reduce((s, b) => s + b.length, 0);
  const result = new Uint8Array(size);
  let at = 0;
  for (const b of out) {
    result.set(b, at);
    at += b.length;
  }
  return result;
}
