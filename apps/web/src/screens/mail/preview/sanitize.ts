// A strict allowlist sanitizer for the HTML of a previewed file (a converted .docx, a Markdown file, the HTML part
// of a .eml). The result is only ever shown in a `sandbox=""` frame whose own CSP forbids everything but data
// images: this is the first of three walls, not the only one. The server's sanitizer (packages/mime) stays on the
// server, it pulls in node-only code; this one is small enough to read in one go.

const KEEP = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'li',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
  'font',
  'center',
]);

// Removed with everything inside them: their content is code, markup of another language or form controls.
const DROP = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'svg',
  'math',
  'template',
  'noscript',
  'title',
  'head',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'dialog',
  'portal',
  'xmp',
  'plaintext',
]);

const GLOBAL_ATTRS = new Set(['title', 'dir', 'lang']);
const ATTRS: Record<string, Set<string>> = {
  a: new Set(['href']),
  img: new Set(['src', 'alt', 'width', 'height']),
  td: new Set(['colspan', 'rowspan', 'align', 'valign', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'scope']),
  table: new Set(['width', 'align', 'border', 'cellpadding', 'cellspacing']),
  col: new Set(['span', 'width']),
  colgroup: new Set(['span']),
  ol: new Set(['start', 'type']),
  font: new Set(['color', 'size', 'face']),
  div: new Set(['align']),
  p: new Set(['align']),
};

const STYLE_PROPS = new Set([
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'text-align',
  'text-decoration',
  'text-indent',
  'line-height',
  'letter-spacing',
  'vertical-align',
  'white-space',
  'margin',
  'margin-top',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'padding',
  'padding-top',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'border',
  'border-top',
  'border-bottom',
  'border-left',
  'border-right',
  'border-collapse',
  'border-color',
  'border-style',
  'border-width',
  'width',
  'height',
  'list-style-type',
]);
// Plain values only: no url(), no expression(), no escapes, no custom properties, no `;`-smuggling.
const STYLE_VALUE = /^[a-z0-9\s#%.,+\-"'()/]*$/i;
const STYLE_BAD =
  /url\s*\(|expression|javascript|@import|behavior|-moz-binding|var\s*\(|image-set|attr\s*\(/i;

export function cleanStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl
      .slice(i + 1)
      .replace(/\s*!important\s*$/i, '')
      .trim();
    if (!STYLE_PROPS.has(prop) || !value || value.length > 200) continue;
    if (!STYLE_VALUE.test(value) || STYLE_BAD.test(value)) continue;
    out.push(`${prop}:${value}`);
  }
  return out.join(';');
}

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const LINK = /^(https?:|mailto:)/i;

/** The scheme test of a URL as a browser reads it: leading control characters and spaces ignored. */
function urlOf(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: browsers drop these before reading the scheme.
  return value.replace(/[\u0000- \u007f-\u009f]+/g, '');
}

function clean(el: Element) {
  const tag = el.tagName.toLowerCase();
  const allowed = ATTRS[tag];
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    let ok = false;
    if (name === 'style') {
      const style = cleanStyle(attr.value);
      if (style) el.setAttribute('style', style);
      else el.removeAttribute(attr.name);
      continue;
    }
    if (!name.startsWith('on') && (GLOBAL_ATTRS.has(name) || allowed?.has(name))) {
      ok = true;
      if (name === 'href' && !LINK.test(urlOf(attr.value))) ok = false;
      if (name === 'src' && !DATA_IMAGE.test(attr.value.trim())) ok = false;
    }
    if (!ok) el.removeAttribute(attr.name);
  }
  if (tag === 'a') {
    if (el.hasAttribute('href')) {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }
  if (tag === 'img' && !el.hasAttribute('src')) el.remove();
}

function walk(parent: Node) {
  for (const node of [...parent.childNodes]) {
    if (node.nodeType === 3) continue; // text
    if (node.nodeType !== 1) {
      node.parentNode?.removeChild(node); // comments, processing instructions
      continue;
    }
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP.has(tag) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      el.remove();
    } else if (KEEP.has(tag)) {
      clean(el);
      if (el.isConnected) walk(el);
    } else {
      // An unknown or layout-only tag: its text stays, the tag goes.
      walk(el);
      el.replaceWith(...el.childNodes);
    }
  }
}

/** The body markup of `html` with only the allowlisted tags and attributes left. */
export function sanitizePreviewHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  walk(doc.body);
  return doc.body.innerHTML;
}

export const FRAME_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

const PAPER = `
html{background:#fff}
body{margin:0;padding:40px 48px;max-width:820px;box-sizing:border-box;color:#1b1b1f;background:#fff;
font:15px/1.6 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
h1,h2,h3,h4{line-height:1.25;margin:1.2em 0 .5em}
p{margin:0 0 .8em}
img{max-width:100%;height:auto}
table{border-collapse:collapse;max-width:100%}
td,th{border:1px solid #d6d6dc;padding:4px 8px;vertical-align:top}
pre,code{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
pre{background:#f3f3f6;padding:12px;border-radius:6px;white-space:pre-wrap}
blockquote{margin:0 0 .8em;padding-left:14px;border-left:3px solid #d6d6dc;color:#55555e}
a{color:#2250d8}
hr{border:0;border-top:1px solid #d6d6dc}
.eml-head td,.eml-head th{border:0;padding:2px 14px 2px 0;text-align:left}
.eml-head th{color:#666;font-weight:500;white-space:nowrap}`;

/** A complete document for the frame's `srcdoc`: the markup is expected to be sanitized already. */
export function frameDocument(bodyHtml: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><style>${PAPER}</style></head><body>${bodyHtml}</body></html>`;
}
