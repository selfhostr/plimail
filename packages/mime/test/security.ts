// What a browser would build from sanitized HTML, checked for anything that could run script.
import { type DefaultTreeAdapterMap, parse } from 'parse5';

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['node'];

const ACTIVE_TAGS = new Set(
  (
    'script iframe frame frameset object embed applet svg math form input button select textarea option ' +
    'meta base link template noscript isindex portal'
  ).split(' '),
);
const URL_ATTRS = new Set([
  'href',
  'src',
  'background',
  'action',
  'formaction',
  'xlink:href',
  'poster',
  'data',
]);
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'cid']);
const SCRIPT_CSS = /expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:/i;
const RASTER = /^data:image\/(?:png|gif|jpe?g|webp|bmp|avif);base64,/i;

const browserUrl = (v: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: what the URL standard strips and trims
  v.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');

function* elements(node: Node): Generator<Element> {
  if ('tagName' in node) yield node;
  for (const child of 'childNodes' in node ? node.childNodes : []) yield* elements(child);
  if ('content' in node && node.content) yield* elements(node.content as Node);
}

export function scriptProblems(html: string): string[] {
  const problems: string[] = [];
  for (const el of elements(parse(html))) {
    const tag = el.tagName;
    if (ACTIVE_TAGS.has(tag)) problems.push(`<${tag}>`);
    for (const { name, value } of el.attrs) {
      if (/^on/i.test(name)) problems.push(`${name} on <${tag}>`);
      if (name === 'style' && SCRIPT_CSS.test(value)) problems.push(`script in the style of <${tag}>`);
      const urls = name === 'srcset' ? value.split(/\s*,\s*/).map((c) => c.split(/\s+/)[0] ?? '') : [];
      if (URL_ATTRS.has(name)) urls.push(value);
      for (const url of urls) {
        const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(browserUrl(url))?.[1]?.toLowerCase();
        if (!scheme || SAFE_SCHEMES.has(scheme)) continue;
        // An image is rendered without script, SVG included; elsewhere only a raster image may be inline.
        const inImage = tag === 'img' && (name === 'src' || name === 'srcset');
        if (scheme === 'data' && (inImage ? /^data:image\//i : RASTER).test(browserUrl(url))) continue;
        problems.push(`${scheme}: in ${name} of <${tag}>`);
      }
    }
    if (tag === 'style') {
      const text = el.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
      if (SCRIPT_CSS.test(text)) problems.push('script in a <style>');
    }
  }
  return problems;
}
