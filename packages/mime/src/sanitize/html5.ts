// The HTML5 pass: email HTML rebuilt the way a browser would build it, before sanitize-html sees
// it. htmlparser2 (inside sanitize-html) has no spec error recovery: a stray </td> closed a cell of
// an outer table, and a </head> after </body> made the whole document look like head.
//
// parse5 sets no limits of its own, and this runs on every body sync prefetches. Markup can cost
// far more than its size (formatting elements re-created after every block, foster parenting,
// repeated <body>), so every tree operation is charged against a budget proportional to the
// input, the tree depth is capped, and large bodies with few tags skip the pass. Past a limit the body is
// sanitized as received, which is safe, only less faithful. parse5 8.1 checks duplicate attribute
// names with a Set past 64 attributes, so a tag with thousands of them no longer needs a guard.
import { type DefaultTreeAdapterMap, defaultTreeAdapter, parse, serialize, type TreeAdapter } from 'parse5';

const MAX_LENGTH = 128 * 1024; // Gmail clips mail past 102 KB, so senders stay under it
const MAX_DEPTH = 512; // Chromium caps its tree depth at 512 too

// htmlparser2 keeps its open elements with Array.unshift, so each start tag costs the current depth:
// 200 000 unclosed <div> (1 MB) took minutes. Past this many start tags the markup is not handed to it
// as received, whatever its size: it goes through the depth-capped rebuild, or, if that gives up, is
// reduced to its text.
const MAX_UNPARSED_TAGS = 20_000;

// Past this many "<" (a report of 5 000 rows and 10 cells has 110 000) neither parser sees the markup: each tag costs
// objects, several when formatting is re-created, and a 10 MB body of them took seconds and over 1.5 GB of memory on
// the server's only thread. The mail is reduced to its text.
const MAX_MARKUP = 150_000;

class TooCostly extends Error {}

function moreStartTagsThan(html: string, limit: number): boolean {
  let count = 0;
  for (let i = html.indexOf('<'); i !== -1; i = html.indexOf('<', i + 1)) {
    const c = html.charCodeAt(i + 1) | 0x20;
    if (c >= 0x61 && c <= 0x7a && ++count > limit) return true;
  }
  return false;
}

function hasMoreMarkupThan(html: string, limit: number): boolean {
  let count = 0;
  for (let i = html.indexOf('<'); i !== -1; i = html.indexOf('<', i + 1)) if (++count > limit) return true;
  return false;
}

const RAW_TEXT = /<(script|style|title|textarea|noscript)(?=[\s/>])/iy;

// Drops comments and the elements whose content a browser never shows as text, in one forward
// pass: each search resumes where the last stopped, and an unclosed one drops the rest.
function withoutHidden(html: string): string {
  const parts: string[] = [];
  let from = 0;
  for (let i = html.indexOf('<'); i !== -1; ) {
    let end = -2;
    if (html.startsWith('<!--', i)) {
      end = html.indexOf('-->', i + 4);
      end = end === -1 ? html.length : end + 3;
    } else {
      RAW_TEXT.lastIndex = i;
      const open = RAW_TEXT.exec(html);
      if (open) {
        const close = new RegExp(`</${open[1]}(?=[\\s/>])`, 'gi');
        close.lastIndex = i + open[0].length;
        const found = close.exec(html);
        const gt = found ? html.indexOf('>', found.index) : -1;
        end = gt === -1 ? html.length : gt + 1;
      }
    }
    if (end === -2) {
      i = html.indexOf('<', i + 1);
      continue;
    }
    parts.push(html.slice(from, i), ' ');
    from = end;
    i = html.indexOf('<', end);
  }
  parts.push(html.slice(from));
  return parts.join('');
}

// No tag survives: hidden content and comments go, every tag is removed, then any "<" left is
// escaped, so nothing can re-form a tag. [^<>] keeps the match from rescanning the rest of the
// text after each unclosed "<".
const textOnly = (html: string, strayBracket = '&lt;'): string =>
  withoutHidden(html)
    .replace(/<[^<>]*>/g, ' ')
    .replaceAll('<', strayBracket);

export function toBrowserTree(html: string, warn: (message: string) => void): string {
  if (!html) return html;
  if (hasMoreMarkupThan(html, MAX_MARKUP)) {
    warn('sanitizeEmail: too much markup, keeping the text only');
    // A space for each stray "<": millions of entities would cost as much as the tags did.
    return textOnly(html, ' ');
  }
  const tagHeavy = moreStartTagsThan(html, MAX_UNPARSED_TAGS);
  if (html.length > MAX_LENGTH && !tagHeavy) return html;
  let budget = 8 * html.length + 4096;
  let depth = 0;
  const charge = (cost: number): void => {
    budget -= cost;
    if (budget < 0) throw new TooCostly('HTML5 rebuild over budget');
  };
  const base = defaultTreeAdapter;
  const adapter: TreeAdapter<DefaultTreeAdapterMap> = {
    ...base,
    createElement(tagName, namespaceURI, attrs) {
      charge(attrs.reduce((sum, a) => sum + a.name.length + a.value.length + 4, 2 * tagName.length + 5));
      return base.createElement(tagName, namespaceURI, attrs);
    },
    insertBefore(parent, node, reference) {
      charge(parent.childNodes.length);
      base.insertBefore(parent, node, reference);
    },
    insertTextBefore(parent, text, reference) {
      charge(parent.childNodes.length);
      base.insertTextBefore(parent, text, reference);
    },
    detachNode(node) {
      charge(node.parentNode?.childNodes.length ?? 0);
      base.detachNode(node);
    },
    adoptAttributes(recipient, attrs) {
      charge(recipient.attrs.length + attrs.length);
      base.adoptAttributes(recipient, attrs);
    },
    onItemPush() {
      depth += 1;
      if (depth > MAX_DEPTH) throw new TooCostly('HTML5 tree too deep');
    },
    onItemPop() {
      depth -= 1;
    },
  };
  try {
    return serialize(parse(html, { treeAdapter: adapter }));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (tagHeavy) {
      warn(`sanitizeEmail: ${reason}; too many tags to sanitize as received, keeping the text only`);
      return textOnly(html);
    }
    warn(`sanitizeEmail: ${reason}; sanitizing the HTML as received`);
    return html;
  }
}
