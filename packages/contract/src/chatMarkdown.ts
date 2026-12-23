// The Markdown of the posts of a posts channel (specs/api/chat.md#posts-channels): headings, bold, italic, strike, inline
// code, code blocks, lists, quotes, links and rules. The web draws what `parseBlocks` finds; `plainText` is the same text
// without its marks, for a title, an excerpt or a notification. A path of its own (`@plimail/contract/chat-markdown`):
// the web's first load, which has the contract, does not carry it.

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'br' }
  | { t: 'strong' | 'em' | 'del'; children: Inline[] }
  | { t: 'link'; href: string; children: Inline[] };

export type Block =
  | { t: 'p'; children: Inline[] }
  | { t: 'h'; level: number; children: Inline[] }
  | { t: 'code'; text: string; lang: string }
  | { t: 'quote'; children: Block[] }
  | { t: 'list'; ordered: boolean; items: Block[][] }
  | { t: 'hr' };

const MAX_DEPTH = 6;
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** The normalized link when `url` is an absolute http, https or mailto one; null for anything else. */
export function safeHref(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed === '' || trimmed.length > 2000) return null;
  try {
    const u = new URL(trimmed);
    return SAFE_PROTOCOLS.has(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

const isAlnum = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);

/** The index of the closing run `mark` after `from` that follows a non-space and is not escaped, or -1. */
function closing(text: string, mark: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const at = text.indexOf(mark, i);
    if (at < 0) return -1;
    if (at > from && text[at - 1] !== '\\' && !isSpace(text[at - 1])) {
      // A longer run (`***`) closes with its last characters: skip into it for a single mark.
      if (mark.length === 1 && text[at + 1] === mark) {
        i = at + 2;
        continue;
      }
      // `***` closes a bold inside which an italic ends: the bold takes the last two marks.
      let end = at;
      if (mark.length === 2) while (text[end + 2] === mark[0]) end += 1;
      return end;
    }
    i = at + 1;
  }
  return -1;
}

/** A written address without the punctuation that ends its sentence; a closing bracket it opened itself stays. */
export function trimUrl(raw: string): string {
  const count = (ch: string) => raw.split(ch).length - 1;
  const spare = { ')': count(')') - count('('), ']': count(']') - count('[') };
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1] as string;
    if (ch === ')' || ch === ']') {
      if (spare[ch] <= 0) break;
      spare[ch] -= 1;
    } else if (!/[.,;:!?'"]/.test(ch)) break;
    end -= 1;
  }
  return raw.slice(0, end);
}

export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ t: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    const rest = () => text.slice(i);
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~>|]/.test(text[i + 1] as string)) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flush();
      out.push({ t: 'br' });
      i += 1;
      continue;
    }
    if (ch === '`') {
      let n = 1;
      while (text[i + n] === '`') n += 1;
      const mark = '`'.repeat(n);
      const end = text.indexOf(mark, i + n);
      if (end > i + n) {
        flush();
        out.push({ t: 'code', text: text.slice(i + n, end).replace(/^ (.*) $/s, '$1') });
        i = end + n;
        continue;
      }
      buf += mark;
      i += n;
      continue;
    }
    if (depth < MAX_DEPTH) {
      const pair = ch === '*' && text[i + 1] === '*' ? '**' : ch === '~' && text[i + 1] === '~' ? '~~' : null;
      if (pair && !isSpace(text[i + 2])) {
        const end = closing(text, pair, i + 2);
        if (end > 0) {
          flush();
          out.push({
            t: pair === '**' ? 'strong' : 'del',
            children: parseInline(text.slice(i + 2, end), depth + 1),
          });
          i = end + 2;
          continue;
        }
      }
      if ((ch === '*' || ch === '_') && text[i + 1] !== ch && !isSpace(text[i + 1])) {
        const word = ch === '_' && isAlnum(text[i - 1]);
        const end = word ? -1 : closing(text, ch, i + 1);
        if (end > 0 && !(ch === '_' && isAlnum(text[end + 1]))) {
          flush();
          out.push({ t: 'em', children: parseInline(text.slice(i + 1, end), depth + 1) });
          i = end + 1;
          continue;
        }
      }
      if (ch === '[') {
        const m = /^\[([^\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/.exec(rest());
        if (m) {
          flush();
          const label = m[1] || m[2] || '';
          const href = safeHref(m[2] ?? '');
          // An unsafe link shows its label as text: nothing to click.
          out.push(
            href ? { t: 'link', href, children: parseInline(label, depth + 1) } : { t: 'text', text: label },
          );
          i += m[0].length;
          continue;
        }
      }
    }
    if ((ch === 'h' || ch === 'H') && !isAlnum(text[i - 1])) {
      const m = /^https?:\/\/[^\s<>]+/i.exec(rest());
      if (m) {
        const url = trimUrl(m[0]);
        const href = safeHref(url);
        if (href) {
          flush();
          out.push({ t: 'link', href, children: [{ t: 'text', text: url }] });
          i += url.length;
          continue;
        }
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

const fence = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const heading = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const bullet = /^( {0,3})([-*+])[ \t]+(.*)$/;
const numbered = /^( {0,3})(\d{1,9})[.)][ \t]+(.*)$/;
const rule = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const quoteLine = /^ {0,3}>[ \t]?(.*)$/;

export function parseBlocks(text: string, depth = 0): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const endPara = () => {
    if (para.length) blocks.push({ t: 'p', children: parseInline(para.join('\n').trim()) });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    const f = fence.exec(line);
    if (f) {
      endPara();
      const mark = f[1] as string;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] as string).trim().startsWith(mark)) {
        body.push(lines[i] as string);
        i += 1;
      }
      i += 1;
      blocks.push({ t: 'code', text: body.join('\n'), lang: f[2] ?? '' });
      continue;
    }
    if (line.trim() === '') {
      endPara();
      i += 1;
      continue;
    }
    const h = heading.exec(line);
    if (h) {
      endPara();
      blocks.push({ t: 'h', level: (h[1] as string).length, children: parseInline(h[2] ?? '') });
      i += 1;
      continue;
    }
    if (rule.test(line)) {
      endPara();
      blocks.push({ t: 'hr' });
      i += 1;
      continue;
    }
    if (quoteLine.test(line)) {
      endPara();
      const inner: string[] = [];
      while (i < lines.length && quoteLine.test(lines[i] as string)) {
        inner.push((quoteLine.exec(lines[i] as string) as RegExpExecArray)[1] as string);
        i += 1;
      }
      blocks.push({
        t: 'quote',
        children: depth < MAX_DEPTH ? parseBlocks(inner.join('\n'), depth + 1) : [],
      });
      continue;
    }
    const item = bullet.exec(line) ?? numbered.exec(line);
    if (item) {
      endPara();
      const ordered = numbered.test(line) && !bullet.test(line);
      const items: Block[][] = [];
      while (i < lines.length) {
        const cur = lines[i] as string;
        const m = ordered ? numbered.exec(cur) : bullet.exec(cur);
        if (!m) break;
        const own: string[] = [m[3] as string];
        i += 1;
        // Lines indented under the item (a nested list, a continuation) belong to it.
        while (i < lines.length) {
          const next = lines[i] as string;
          if (/^( {2,}|\t)\S/.test(next)) own.push(next.replace(/^( {2,4}|\t)/, ''));
          else if (next.trim() === '' && /^( {2,}|\t)\S/.test(lines[i + 1] ?? '')) own.push('');
          else break;
          i += 1;
        }
        items.push(depth < MAX_DEPTH ? parseBlocks(own.join('\n'), depth + 1) : []);
      }
      blocks.push({ t: 'list', ordered, items });
      continue;
    }
    para.push(line);
    i += 1;
  }
  endPara();
  return blocks;
}

function inlineText(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => (n.t === 'br' ? ' ' : n.t === 'text' || n.t === 'code' ? n.text : inlineText(n.children)))
    .join('');
}

function blockText(b: Block): string {
  switch (b.t) {
    case 'p':
    case 'h':
      return inlineText(b.children);
    case 'code':
      return b.text;
    case 'quote':
      return b.children.map(blockText).join(' ');
    case 'list':
      return b.items.map((item) => item.map(blockText).join(' ')).join(' ');
    default:
      return '';
  }
}

/** The text on one line without its marks: a link is its words, a list its items, a rule nothing. */
export function plainText(markdown: string): string {
  return parseBlocks(markdown).map(blockText).join(' ').replace(/\s+/g, ' ').trim();
}

/** A piece of a plain message: some text, or an address as written with what it links to. */
export type LinkPart = { text: string; href?: string };

/** Code between backticks (its addresses are not links), or an http(s) address. */
const CODE_OR_URL = /```[\s\S]*?(?:```|$)|`[^`\n]+`|(?<![\p{L}\p{N}])https?:\/\/[^\s<>]+/giu;

/** A plain message (not a post: no Markdown) cut around its web addresses. */
export function splitLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let from = 0;
  for (const m of text.matchAll(CODE_OR_URL)) {
    if (m[0].startsWith('`')) continue;
    const url = trimUrl(m[0]);
    const href = safeHref(url);
    if (!href) continue;
    if (m.index > from) parts.push({ text: text.slice(from, m.index) });
    parts.push({ text: url, href });
    from = m.index + url.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

function inlineLinks(nodes: readonly Inline[]): string[] {
  return nodes.flatMap((n) => (n.t === 'link' ? [n.href] : 'children' in n ? inlineLinks(n.children) : []));
}

function blockLinks(b: Block): string[] {
  switch (b.t) {
    case 'p':
    case 'h':
      return inlineLinks(b.children);
    case 'quote':
      return b.children.flatMap(blockLinks);
    case 'list':
      return b.items.flat().flatMap(blockLinks);
    default:
      return [];
  }
}

/** The web addresses a text links to, each once, in order, those in code left out. `markdown`: the text of a post. */
export function linksOf(text: string, markdown = false): string[] {
  const all = markdown
    ? parseBlocks(text).flatMap(blockLinks)
    : splitLinks(text).flatMap((p) => (p.href ? [p.href] : []));
  return [...new Set(all)].filter((u) => /^https?:/.test(u));
}
