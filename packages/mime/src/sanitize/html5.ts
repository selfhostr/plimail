// The HTML5 pass: email HTML rebuilt the way a browser would build it, before sanitize-html sees
// it. htmlparser2 (inside sanitize-html) has no spec error recovery: a stray </td> closed a cell of
// an outer table, and a </head> after </body> made the whole document look like head.
//
// parse5 sets no limits of its own, and this runs on every body sync prefetches. Markup can cost
// far more than its size (formatting elements re-created after every block, foster parenting,
// repeated <body>), so every tree operation is charged against a budget proportional to the
// input, the tree depth is capped, and large bodies skip the pass. Past a limit the body is
// sanitized as received, which is safe, only less faithful. parse5 8.1 checks duplicate attribute
// names with a Set past 64 attributes, so a tag with thousands of them no longer needs a guard.
import { type DefaultTreeAdapterMap, defaultTreeAdapter, parse, serialize, type TreeAdapter } from 'parse5';

const MAX_LENGTH = 128 * 1024; // Gmail clips mail past 102 KB, so senders stay under it
const MAX_DEPTH = 512; // Chromium caps its tree depth at 512 too

class TooCostly extends Error {}

export function toBrowserTree(html: string, warn: (message: string) => void): string {
  if (!html || html.length > MAX_LENGTH) return html;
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
    warn(
      `sanitizeEmail: ${err instanceof Error ? err.message : String(err)}; sanitizing the HTML as received`,
    );
    return html;
  }
}
