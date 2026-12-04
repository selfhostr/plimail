// CSS text passes: style element text and style attribute values. None of them parses CSS; each
// is a forward scan that edits only what it recognizes and copies the rest as it was.
import { rewriteEscapedCssUrls } from './cssTokens.ts';
import { remoteUrl } from './remoteUrl.ts';
import { indexOfCi, replaceElements } from './text.ts';

// `</style` and `<style` inside CSS text turned into `<\/style` and `<\style`: the same text to
// CSS, but no tag to the HTML parser. Deleting part of the CSS joins the text on either side, and
// `</` before the deletion with `style` after it would close the element early, letting whatever
// followed in the CSS reach the document as markup. `<!--` (a CDO token, which CSS skips like
// white space) becomes a space, so no stored body holds a comment, and no comment-shaped storage
// marker (<!--mf-…-->), outside the places Plimail writes one.
export const sealStyleText = (css: string): string =>
  css.replace(/<!--/g, ' ').replace(/<(\/?)(style)/gi, '<\\$1$2');

// Every <style> element's text rewritten, then sealed.
export const mapStyleBlocks = (html: string, rewrite: (css: string) => string): string =>
  replaceElements(html, 'style', (open, css, close) => open + sealStyleText(rewrite(css)) + close);

// http:// inside url( upgraded to https:// (mixed content on an https host never loads).
export const upgradeCssHttp = (css: string): string =>
  css.replace(/url\(\s*(['"]?)http:\/\//gi, (_m, quote: string) => `url(${quote}https://`);

// Script that only old engines ran from CSS (IE's expression() and behavior, Firefox's
// -moz-binding, javascript: URLs) renamed so no engine reads it. No current browser runs any of
// it; this is defence in depth, not the boundary.
export const neutralizeScriptCss = (css: string): string =>
  css
    .replace(/expression\s*\(/gi, 'invalid(')
    .replace(/(?:java|vb)script\s*:/gi, 'invalid:')
    .replace(/-moz-binding/gi, '-invalid')
    .replace(/\bbehavior\s*:/gi, 'invalid:');

// --- Dark-mode clean-up -------------------------------------------------------------------------

const DARK_FEATURE = /prefers-color-scheme\s*:\s*dark/gi;
export const LIGHT_ONLY = /\b(?:only\s+light|light\s+only)\b/i;

// The index past the `}` closing the block opened at `open`, with at most one nested level, or -1.
function blockEnd(css: string, open: number): number {
  let depth = 1;
  for (let i = open + 1; i < css.length; i += 1) {
    const c = css[i];
    if (c === '{') {
      if (depth === 2) return -1;
      depth = 2;
    } else if (c === '}') {
      if (depth === 1) return i + 1;
      depth = 1;
    }
  }
  return -1;
}

// @media blocks whose condition includes prefers-color-scheme: dark, cut out and pushed onto
// `moved` with that feature turned into one that always holds (min-width: 0px), so the block's
// other conditions still apply when the reader switches it on.
export function takeDarkMediaBlocks(css: string, moved: string[]): string {
  const media = /@media\b/gi;
  let out = '';
  let pos = 0;
  for (let m = media.exec(css); m; m = media.exec(css)) {
    const open = css.indexOf('{', media.lastIndex);
    if (open === -1) break;
    const prelude = css.slice(media.lastIndex, open);
    DARK_FEATURE.lastIndex = 0;
    const end = DARK_FEATURE.test(prelude) ? blockEnd(css, open) : -1;
    if (end === -1) {
      media.lastIndex = open;
      continue;
    }
    moved.push(`@media${prelude.replace(DARK_FEATURE, 'min-width: 0px')}${css.slice(open, end)}`);
    out += css.slice(pos, m.index);
    pos = end;
    media.lastIndex = end;
  }
  return out + css.slice(pos);
}

// Rules whose selector holds an Outlook dark-mode attribute ([data-ogsc], [data-ogsb]), removed
// from the `[` to the `}` closing the rule.
export function dropOutlookDarkRules(css: string): string {
  let out = '';
  let pos = 0;
  let from = 0;
  for (;;) {
    const open = css.indexOf('[', from);
    if (open === -1) break;
    const close = css.indexOf(']', open + 1);
    if (close === -1) break;
    if (!/data-og/i.test(css.slice(open + 1, close))) {
      from = close + 1;
      continue;
    }
    const ruleOpen = css.indexOf('{', close + 1);
    if (ruleOpen === -1) break;
    const ruleClose = css.indexOf('}', ruleOpen + 1);
    if (ruleClose === -1) break;
    out += css.slice(pos, open);
    pos = ruleClose + 1;
    from = pos;
  }
  return out + css.slice(pos);
}

// color-scheme declarations removed (the frame decides); `flags.lightOnly` set when one asked to
// stay light.
export const dropColorScheme = (css: string, flags: { lightOnly: boolean }): string =>
  css.replace(/\bcolor-scheme\s*:[^;!}]+;?/gi, (decl) => {
    if (LIGHT_ONLY.test(decl)) flags.lightOnly = true;
    return '';
  });

// filter: invert(…) declarations removed: they fake dark mode by flipping the page. A declaration
// ends at its `;` (removed with it) or at the `}` of its rule (kept), whichever comes first.
export function dropInvertFilters(css: string): string {
  const invert = /\bfilter\s*:\s*invert\(/gi;
  let out = '';
  let pos = 0;
  for (let m = invert.exec(css); m; m = invert.exec(css)) {
    const paren = css.indexOf(')', invert.lastIndex);
    if (paren === -1) break;
    const semi = css.indexOf(';', paren + 1);
    const brace = css.indexOf('}', paren + 1);
    out += css.slice(pos, m.index);
    if (brace !== -1 && (semi === -1 || brace < semi)) pos = brace;
    else pos = semi === -1 ? css.length : semi + 1;
    invert.lastIndex = pos;
  }
  return out + css.slice(pos);
}

// --- Remote URLs in CSS ---------------------------------------------------------------------------

// Remote: http(s) or protocol-relative, which the email frame resolves to https. Leading
// whitespace is ignored, as browsers ignore it.
export const REMOTE_URL = /^\s*(?:https?:)?\/\//i;

export type CssUrlKind = 'url' | 'string' | 'import';
// A remote reference as written: `before` + `value` + `after` is `text`, and `value` is the URL's
// own characters, so a rewrite can swap the URL alone.
export interface CssUrlToken {
  text: string;
  before: string;
  value: string;
  after: string;
}
export type CssUrlRewrite = (kind: CssUrlKind, url: string, token: CssUrlToken) => string;

const isCssSpace = (c: string | undefined): boolean =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

// A forward-only search: the answer for a needle is reused while `from` stays between the last
// start and the last hit, so no text is scanned twice for the same needle.
function forwardSearch(text: string): (needle: string, from: number) => number {
  const last = new Map<string, { from: number; at: number }>();
  return (needle, from) => {
    const hit = last.get(needle);
    if (hit && hit.from <= from && (hit.at === -1 || hit.at >= from)) return hit.at;
    const at = needle.length > 1 ? indexOfCi(text, needle, from) : text.indexOf(needle, from);
    last.set(needle, { from, at });
    return at;
  };
}

// --- Parked remote URLs ------------------------------------------------------------------------

// A remote URL of a <style> text as stored: kept, but inside a data: URL, which the browser reads
// without any request, so the stored body loads nothing from the sender wherever it is shown. Its
// characters are letters, digits and `%-._~`: nothing that ends a url(), a string or an attribute.
// Serve time reads it back (rewriteCssUrls reports it as the remote URL it holds), so blocking
// counts it for the reader's banner and the image proxy can load it once images are allowed. One
// that a sender writes himself is no more than the remote URL inside it, written plainly.
const PARKED = 'data:,plimail-remote,';

export const parkRemoteUrl = (url: string): string =>
  PARKED +
  encodeURIComponent(url).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// The remote URL a parked value holds (as written there), or null when it is not one: anything
// else, including a parked value whose content is not an absolute http(s) or protocol-relative URL,
// stays the inert data: URL it is.
export function parkedRemoteUrl(value: string): string | null {
  const v = value.trim();
  if (!v.startsWith(PARKED)) return null;
  let url: string;
  try {
    url = decodeURIComponent(v.slice(PARKED.length));
  } catch {
    return null;
  }
  return REMOTE_URL.test(url) && remoteUrl(url) !== null ? url.trim() : null;
}

// The remote URL a url() or image-set() value loads, written plainly or parked, else null.
const literalRemote = (value: string): string | null =>
  REMOTE_URL.test(value) ? value.trim() : parkedRemoteUrl(value);

// Every remote URL loaded by CSS text, replaced by `rewrite`: url(…) tokens ('url'), quoted URLs
// inside image-set() ('string') and @import rules through their `;` ('import'). Two passes, each
// linear in the length of the CSS. The first matches the URLs as written, as the old backend did,
// so ordinary mail comes out exactly as before. The second reads what is left the way the
// browser's tokenizer does (./cssTokens.ts: escapes decoded, comments skipped, URLs parsed as
// WHATWG URLs) and catches every remote URL the first could not see, including any that the
// first pass's removals brought together. The first pass also reads parked URLs (above) as the
// remote URLs they hold; the second, which decodes escapes, leaves them as the data: URLs they are.
export const rewriteCssUrls = (css: string, rewrite: CssUrlRewrite): string =>
  rewriteEscapedCssUrls(rewriteLiteralCssUrls(css, rewrite), rewrite);

// <style> text at store time: every remote url() and image-set() URL written plainly is parked,
// remote @imports are dropped, and a URL that is remote only once escapes are decoded or the URL is
// parsed (`\75rl(https://…)`, `url(\68ttps://…)`, `https:\\host`) is emptied for good.
export const parkRemoteCssUrls = (css: string): string =>
  rewriteEscapedCssUrls(
    rewriteLiteralCssUrls(css, (kind, url, token) =>
      kind === 'import' ? '' : token.before + parkRemoteUrl(url) + token.after,
    ),
    (kind, _url, token) => (kind === 'import' ? '' : token.before + token.after),
  );

function rewriteLiteralCssUrls(css: string, rewrite: CssUrlRewrite): string {
  const n = css.length;
  const find = forwardSearch(css);

  // The url( token starting at `start`, or null when it is not one.
  const urlToken = (start: number): { value: string; end: number; token: CssUrlToken } | null => {
    let j = start + 4;
    while (j < n && isCssSpace(css[j])) j += 1;
    let valueStart = j;
    let valueEnd: number;
    let k: number;
    const quote = css[j];
    if (quote === '"' || quote === "'") {
      const closing = find(quote, j + 1);
      if (closing === -1) return null;
      valueStart = j + 1;
      valueEnd = closing;
      k = closing + 1;
    } else {
      k = j;
      while (k < n && !'()"\''.includes(css[k] ?? '') && !isCssSpace(css[k])) k += 1;
      valueEnd = k;
    }
    while (k < n && isCssSpace(css[k])) k += 1;
    if (css[k] !== ')') return null;
    const end = k + 1;
    const value = css.slice(valueStart, valueEnd);
    return {
      value,
      end,
      token: {
        text: css.slice(start, end),
        before: css.slice(start, valueStart),
        value,
        after: css.slice(valueEnd, end),
      },
    };
  };

  let out = '';
  let i = 0;
  while (i < n) {
    let kind: 'url' | 'set' | 'import' | null = null;
    let at = n;
    for (const [k, needle] of [
      ['url', 'url('],
      ['set', 'image-set('],
      ['import', '@import'],
    ] as const) {
      const hit = find(needle, i);
      if (hit !== -1 && hit < at) {
        at = hit;
        kind = k;
      }
    }
    if (kind === null) break;
    out += css.slice(i, at);

    if (kind === 'url') {
      const t = urlToken(at);
      const remote = t && literalRemote(t.value);
      if (t && remote) {
        out += rewrite('url', remote, t.token);
        i = t.end;
      } else {
        out += css.slice(at, at + 4);
        i = at + 4;
      }
      continue;
    }

    if (kind === 'import') {
      const semi = find(';', at);
      const end = semi === -1 ? n : semi + 1;
      let j = at + 7;
      while (j < end && isCssSpace(css[j])) j += 1;
      let target = '';
      const quote = css[j];
      if (css.slice(j, j + 4).toLowerCase() === 'url(') target = urlToken(j)?.value ?? '';
      else if (quote === '"' || quote === "'") {
        const closing = find(quote, j + 1);
        target = closing === -1 ? '' : css.slice(j + 1, closing);
      }
      const remote = literalRemote(target);
      if (remote) {
        const text = css.slice(at, end);
        out += rewrite('import', remote, { text, before: text, value: '', after: '' });
        i = end;
      } else {
        out += css.slice(at, at + 7);
        i = at + 7;
      }
      continue;
    }

    // image-set( … ) up to its matching `)`, with its quoted URLs and url() tokens rewritten.
    let k = at + 'image-set('.length;
    out += css.slice(at, k);
    let depth = 1;
    while (k < n && depth > 0) {
      const c = css[k] ?? '';
      if (c === '"' || c === "'") {
        const closing = find(c, k + 1);
        const valueEnd = closing === -1 ? n : closing;
        const stop = closing === -1 ? n : closing + 1;
        const value = css.slice(k + 1, valueEnd);
        const remote = literalRemote(value);
        out += remote
          ? rewrite('string', remote, {
              text: css.slice(k, stop),
              before: c,
              value,
              after: closing === -1 ? '' : c,
            })
          : css.slice(k, stop);
        k = stop;
      } else if (css.slice(k, k + 4).toLowerCase() === 'url(') {
        const t = urlToken(k);
        const remote = t && literalRemote(t.value);
        if (t && remote) {
          out += rewrite('url', remote, t.token);
          k = t.end;
        } else {
          out += css.slice(k, k + 4);
          k += 4;
          depth += 1;
        }
      } else {
        if (c === '(') depth += 1;
        else if (c === ')') depth -= 1;
        out += c;
        k += 1;
      }
    }
    i = k;
  }
  return out + css.slice(i);
}

// Remote loads in CSS made inert: url() and image-set() URLs become data:, (draws nothing, holds
// no quote, so it is safe in any attribute) and remote @imports are dropped.
export const blockCssUrls = (css: string): string =>
  rewriteCssUrls(css, (kind) => (kind === 'import' ? '' : kind === 'url' ? 'url(data:,)' : '"data:,"'));
