// Two sanitizers never serialize HTML the same way (attribute order, quotes, entities, wrappers), so
// the render differential does not compare the HTML string. It compares what the reader gets from
// it: the visible text, the elements and attributes kept, the links, the images (and where they
// load from), the CSS URLs, and anything that could run.
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import type { Json } from '../types.ts';

type Node = {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
  content?: Node;
};

const PROXY = /^\/api\/mail\/messages\/[^/]+\/image\?u=([^&]*)(?:&(?:amp;)?w=(\d+))?$/;
const HIDDEN_TEXT = new Set(['script', 'style', 'template', 'noscript', 'title', 'head']);
const UNSAFE_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'object',
  'embed',
  'form',
  'base',
  'applet',
  'meta',
]);

/** An image or link URL as the reader sees it: proxy URLs decoded, data: URIs summarized. */
export function urlClass(url: string): string {
  const u = url.trim();
  const proxy = PROXY.exec(u);
  if (proxy) {
    let target = proxy[1] ?? '';
    try {
      target = decodeURIComponent(target);
    } catch {
      // keep it encoded
    }
    return `proxy:${target}${proxy[2] ? ` w=${proxy[2]}` : ''}`;
  }
  const data = /^data:([^;,]*)(;base64)?,(.*)$/is.exec(u);
  if (data) {
    const payload = data[3] ?? '';
    const raw = data[2] ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload));
    return `data:${(data[1] ?? '').toLowerCase()} ${raw.length}B sha1=${createHash('sha1').update(raw).digest('hex').slice(0, 10)}`;
  }
  return u;
}

const CSS_URL = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

export type HtmlFeatures = {
  /** Visible text, whitespace collapsed. */
  text: string;
  /** Element name -> count (html, head and body left out: parsers add them). */
  tags: { [tag: string]: number };
  /** Attribute names seen, sorted. */
  attributes: string[];
  links: string[];
  images: string[];
  /** url() references in style attributes and <style> blocks. */
  cssUrls: string[];
  /** Things that could run or leave the page: script-like tags, on* handlers, javascript: URLs. */
  unsafe: string[];
};

export function htmlFeatures(html: string): HtmlFeatures {
  const doc = parse(html) as unknown as Node;
  const text: string[] = [];
  const tags: { [tag: string]: number } = {};
  const attributes = new Set<string>();
  const links: string[] = [];
  const images: string[] = [];
  const cssUrls: string[] = [];
  const unsafe: string[] = [];
  const css = (s: string) => {
    for (const m of s.matchAll(CSS_URL)) cssUrls.push(urlClass(m[2] ?? ''));
    if (/expression\s*\(|javascript:|behavior\s*:/i.test(s)) unsafe.push(`css:${s.slice(0, 60)}`);
  };
  const walk = (n: Node, hidden: boolean) => {
    if (n.nodeName === '#text') {
      if (!hidden) text.push(n.value ?? '');
      return;
    }
    const tag = n.tagName;
    let hide = hidden;
    if (tag) {
      if (!['html', 'head', 'body'].includes(tag)) tags[tag] = (tags[tag] ?? 0) + 1;
      if (UNSAFE_TAGS.has(tag) && !(tag === 'meta' && !n.attrs?.some((a) => a.name === 'http-equiv')))
        unsafe.push(`<${tag}>`);
      if (HIDDEN_TEXT.has(tag)) hide = true;
      if (tag === 'style') css((n.childNodes ?? []).map((c) => c.value ?? '').join(''));
      for (const a of n.attrs ?? []) {
        attributes.add(a.name);
        if (/^on/i.test(a.name)) unsafe.push(`${tag}[${a.name}]`);
        if (/^\s*(javascript|vbscript):/i.test(a.value))
          unsafe.push(`${tag}[${a.name}=${a.value.trim().slice(0, 30)}]`);
        if (a.name === 'style') css(a.value);
        if (tag === 'a' && a.name === 'href') links.push(urlClass(a.value));
        if (tag === 'img' && a.name === 'src') images.push(urlClass(a.value));
        if (tag === 'img' && a.name === 'srcset')
          images.push(
            `srcset:${a.value
              .split(',')
              .map((s) => urlClass(s.trim().split(/\s+/)[0] ?? ''))
              .join(' | ')}`,
          );
        if (a.name === 'background') images.push(`background:${urlClass(a.value)}`);
      }
      if (['p', 'div', 'br', 'tr', 'li', 'td', 'h1', 'h2', 'h3', 'table'].includes(tag)) text.push(' ');
    }
    for (const c of n.childNodes ?? []) walk(c, hide);
    if (n.content) walk(n.content, true);
  };
  walk(doc, false);
  return {
    text: text.join('').replace(/\s+/g, ' ').trim(),
    tags,
    attributes: [...attributes].sort(),
    links,
    images,
    cssUrls,
    unsafe,
  };
}

/** A long string kept short in the comparison: the start, the length and a hash of the rest. */
export function digest(s: string, keep = 400): string {
  if (s.length <= keep) return s;
  const h = createHash('sha1').update(s).digest('hex').slice(0, 10);
  return `${s.slice(0, keep)}… [${s.length} chars, sha1=${h}]`;
}

export function featuresJson(html: string | null): Json {
  if (html === null) return null;
  const f = htmlFeatures(html);
  return { ...f, text: digest(f.text) };
}
