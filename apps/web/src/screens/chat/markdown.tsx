// A small Markdown renderer for the posts of a posts channel: headings, bold, italic, strike, inline code, code
// blocks, lists, quotes, links and rules. It builds React elements, never HTML: raw HTML in the text is text, and
// a link keeps its href only when it is http, https or mailto (`safeHref`).
import { createElement, type ReactNode } from 'react';
import s from './Chat.module.css';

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

const trailing = /[.,;:!?'")\]]+$/;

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
        const url = m[0].replace(trailing, '');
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

function renderInline(nodes: readonly Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    const key = i;
    switch (n.t) {
      case 'text':
        return n.text;
      case 'br':
        return <br key={key} />;
      case 'code':
        return (
          <code key={key} className={s.mdCode}>
            {n.text}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInline(n.children)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(n.children)}</em>;
      case 'del':
        return <del key={key}>{renderInline(n.children)}</del>;
      case 'link':
        return (
          <a key={key} href={n.href} target="_blank" rel="noopener noreferrer" className={s.mdLink}>
            {renderInline(n.children)}
          </a>
        );
      default:
        return null;
    }
  });
}

function renderBlocks(blocks: readonly Block[]): ReactNode[] {
  return blocks.map((b, i) => {
    const key = i;
    switch (b.t) {
      case 'p':
        return <p key={key}>{renderInline(b.children)}</p>;
      case 'h':
        return createElement(
          `h${Math.min(6, b.level + 2)}`,
          { key, className: s.mdHeading, 'data-level': b.level },
          renderInline(b.children),
        );
      case 'code':
        return (
          <pre key={key} className={s.mdPre}>
            <code>{b.text}</code>
          </pre>
        );
      case 'quote':
        return (
          <blockquote key={key} className={s.mdQuote}>
            {renderBlocks(b.children)}
          </blockquote>
        );
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return (
          <Tag key={key} className={s.mdList}>
            {b.items.map((item, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the items of one text never move
              <li key={j}>{renderBlocks(item)}</li>
            ))}
          </Tag>
        );
      }
      case 'hr':
        return <hr key={key} className={s.mdRule} />;
      default:
        return null;
    }
  });
}

/** The text as Markdown. */
export function Markdown({ text }: { text: string }) {
  return <div className={s.markdown}>{renderBlocks(parseBlocks(text))}</div>;
}
