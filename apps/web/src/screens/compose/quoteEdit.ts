// The quoted original as it is edited in its frame (Quote.tsx): the page the frame opens with, and what an edit
// makes of the message, its HTML (`quotedBodyHtml`) and its text (`quotedBody`). Both parts leave with the message,
// so both are written from what the frame holds: a line removed on screen must not stay in the other one. What the
// frame cannot show (hidden text, comments) is not in it, so an edited quote never carries it either.
// Nothing here touches the app's own document.

/** Where a picture's own address waits while the frame shows another one, or none. */
const SRC = 'data-plimail-src';

/** What the reading side shows a picture from: this server's proxy, or its store of inline images. */
const PROXIED = /^\/api\/mail\/messages\/[^/]+\/image\?u=([^&]+)/;
const LOCAL = /^\/api\/mail\/inline\//;
/** The smallest ones stay inside the HTML; a bigger one would weigh on the copy of the draft kept in this browser. */
const SMALL = 64 * 1024;
const isSmallData = (src: string) => /^data:image\/(?:png|jpe?g|gif|webp);/i.test(src) && src.length <= SMALL;

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const sourcesOf = (html: string) =>
  [...parse(html).body.querySelectorAll('img')].map((i) => i.getAttribute('src') ?? '');

/**
 * The address each picture of `quote` can be shown from, by the one it is sent with. `served` is the same mail as
 * the reading side has it. A remote picture is here only when it was let through the proxy: its own address is
 * never loaded, it would tell the sender. An inline one (`cid:`) is the picture at the same place there; when the two
 * do not count the same, none is given rather than a wrong one.
 */
export function quoteImagesOf(
  quote: string | null | undefined,
  served: string | null | undefined,
): Record<string, string> {
  if (!quote || !served) return {};
  const own = sourcesOf(quote);
  const theirs = sourcesOf(served);
  const out: Record<string, string> = {};
  for (const src of theirs) {
    const raw = PROXIED.exec(src)?.[1];
    if (!raw) continue;
    try {
      out[decodeURIComponent(raw)] = src;
    } catch {
      // not an address the server wrote: not shown
    }
  }
  if (own.length === theirs.length) {
    own.forEach((src, i) => {
      const at = theirs[i] ?? '';
      if (/^cid:/i.test(src) && (LOCAL.test(at) || isSmallData(at))) out[src] = at;
    });
  }
  return out;
}

const HIDDEN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|!|$))/i;
const FOLDED = /(?:^|;)\s*max-height\s*:\s*0(?:px)?\s*(?:;|!|$)/i;

/** The quote's HTML as the frame shows it. */
export function frameContent(html: string, shown: Readonly<Record<string, string>> = {}): string {
  const doc = parse(html);
  // The sent copy keeps no stylesheet (the server's sanitizer): what it hid would come back at the recipient's, so
  // the frame shows the quote without it, as it will arrive.
  for (const el of doc.querySelectorAll('style,script,link,meta,base,title,template')) el.remove();
  for (const el of doc.body.querySelectorAll('[style],[hidden]')) {
    const style = el.getAttribute('style') ?? '';
    if (el.hasAttribute('hidden') || HIDDEN.test(style) || FOLDED.test(style)) el.remove();
  }
  const comments = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  const found: Node[] = [];
  while (comments.nextNode()) found.push(comments.currentNode);
  for (const c of found) c.parentNode?.removeChild(c);

  for (const img of doc.body.querySelectorAll('img')) {
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    img.removeAttribute(SRC);
    const own = img.getAttribute('src');
    if (own === null || /^data:image\//i.test(own)) continue;
    img.setAttribute(SRC, own);
    const src = Object.hasOwn(shown, own) ? shown[own] : undefined;
    if (src && (PROXIED.test(src) || LOCAL.test(src) || isSmallData(src))) img.setAttribute('src', src);
    else img.removeAttribute('src');
  }
  return doc.body.innerHTML;
}

/** Mails that paint their own colours were drawn for a white page (the same test as the server's reading page). */
const PAINTS = /\bcolor\s*[:=]|\bbgcolor\s*=|\bbackground(?:-color|-image)?\s*[:=]/i;
const INVERT = 'invert(.93) hue-rotate(180deg)';

/**
 * The frame's document. Its policy is stricter than the page's, which it also inherits: no script, and no picture
 * from anywhere but this server.
 */
export function frameDocument(
  content: string,
  theme: 'dark' | 'light',
  label: string,
  origin: string,
): string {
  const inverted = theme === 'dark' && PAINTS.test(content);
  const ink = theme === 'dark' && !inverted ? '#d4d7dc' : '#1f2329';
  const css = [
    '@font-face{font-family:"Inter Variable";font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-wght-normal.woff2) format("woff2")}',
    `html{color-scheme:${theme};background:transparent}`,
    `body{margin:0;padding:1px 0;outline:0;font:14px/1.6 "Inter Variable",Inter,system-ui,sans-serif;color:${ink};overflow-wrap:break-word}`,
    'img{max-width:100%!important;height:auto!important}table{max-width:100%!important}',
    `img[${SRC}]:not([src]){outline:1px dashed #8a8f98;min-width:20px;min-height:20px}`,
    inverted ? `html{filter:${INVERT}}img,[style*="url("]{filter:${INVERT}}` : '',
  ].join('');
  const policy = `default-src 'none'; img-src ${origin} data:; style-src 'unsafe-inline'; font-src ${origin}; form-action 'none'; base-uri 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>${css}</style></head><body contenteditable="true" spellcheck="false" role="textbox" aria-multiline="true" aria-label="${label.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}">${content}</body></html>`;
}

const BLOCKS =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|DD|DIV|DL|DT|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|OL|P|PRE|SECTION|TABLE|TR|UL)$/;
const SPACED = /^(?:P|H[1-6]|UL|OL|PRE)$/;

/** The text of a quote: lines and paragraphs as they show, a cited block under `> `. */
export function quoteText(root: Node): string {
  let out = '';
  const line = () => {
    out = out.replace(/[ \t]+$/, '');
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const gap = () => {
    line();
    if (out && !out.endsWith('\n\n')) out += '\n';
  };
  const walk = (node: Node, pre: boolean) => {
    if (node.nodeType === 3) {
      const text = (node.nodeValue ?? '').replace(/\u00a0/g, ' ');
      if (pre) {
        out += text;
        return;
      }
      const flat = text.replace(/\s+/g, ' ');
      out += /(?:^|\s)$/.test(out) ? flat.replace(/^ /, '') : flat;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const name = el.nodeName.toUpperCase();
    if (name === 'BR') {
      out = `${out.replace(/[ \t]+$/, '')}\n`;
      return;
    }
    if (name === 'STYLE' || name === 'SCRIPT') return;
    if (name === 'BLOCKQUOTE') {
      line();
      const inner = quoteText(el);
      if (inner) {
        out += `${inner
          .split('\n')
          .map((l) => (l ? `> ${l}` : '>'))
          .join('\n')}\n`;
      }
      return;
    }
    const edge = SPACED.test(name) ? gap : BLOCKS.test(name) ? line : null;
    edge?.();
    if (name === 'LI') out += '- ';
    for (const child of [...el.childNodes]) walk(child, pre || name === 'PRE');
    if (name === 'A') {
      // As the server writes the text of what is typed above: a link keeps its target.
      const href = el.getAttribute('href') ?? '';
      const label = (el.textContent ?? '').trim();
      if (/^https?:/i.test(href) && label && label !== href) out += ` (${href})`;
    }
    if (name === 'TD' || name === 'TH') out += ' ';
    edge?.();
  };
  for (const child of [...root.childNodes]) walk(child, false);
  return out
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What the frame's body makes of the message. Both are empty when nothing is left: nothing is quoted. */
export function editedQuote(body: Element): { quotedBody: string; quotedBodyHtml: string } {
  // Read again in a document that loads nothing: on a copy that belongs to the frame, giving a picture its own
  // address back would fetch it.
  const copy = parse(body.innerHTML).body;
  for (const img of copy.querySelectorAll(`img[${SRC}]`)) {
    img.setAttribute('src', img.getAttribute(SRC) ?? '');
    img.removeAttribute(SRC);
  }
  const text = quoteText(copy);
  if (!text && !copy.querySelector('img')) return { quotedBody: '', quotedBodyHtml: '' };
  return { quotedBody: text ? `\n\n${text}` : '', quotedBodyHtml: copy.innerHTML };
}
