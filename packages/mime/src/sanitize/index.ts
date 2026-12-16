// Email HTML sanitizing: the boundary that keeps untrusted mail from running script in the reader.
//
// Rules (behaviour; the old backend's services/emailSanitizer.js is the reference):
//
// Store time, sanitizeEmail, once per body before it is stored:
// - The HTML is first rebuilt as a browser would (parse5), within a budget proportional to its
//   size, a depth cap of 512 and a 128 KiB size cap; past any of them it is sanitized as received,
//   except markup with over 20 000 start tags, which is always rebuilt or else reduced to its text.
// - <head> goes with its text; its <style> elements stay, minus Outlook-only <!--[if mso]> blocks.
// - Allowed tags: text blocks, lists, tables, a, img, figure, inline formatting, font, center,
//   strike, and <style>. Everything else is discarded but its text kept; the text of script,
//   style (when not allowed), textarea, option, noscript and title is dropped. So no script,
//   iframe, object, embed, svg, math, form, input, button, meta, base, link or template.
// - Allowed attributes: style, class, id, layout attributes (align, valign, width, height, bgcolor,
//   color, border, cellpadding, cellspacing, colspan, rowspan, nowrap, dir, lang, background) on
//   every tag; a: href name target title rel; img: src alt width height border srcset sizes
//   loading decoding; table: summary; td/th: abbr axis headers scope. No on* handler survives.
// - URL schemes: http, https, mailto, cid; img also data:; table/tr/td/th backgrounds also data:,
//   but only a base64 raster image (png gif jpeg webp bmp avif). Any other data: background goes.
// - URL attributes are read as the browser reads them (tabs and newlines dropped, ends trimmed),
//   and http:// is upgraded to https:// in src, srcset, background and CSS url().
// - Links: rel="noopener noreferrer" always; target kept as written. href normalized: https and
//   mailto/cid kept, http and // upgraded, a bare domain (example.com) gets https://, relative,
//   fragment, javascript:, data: and vbscript: hrefs are dropped (the frame is same-origin srcdoc).
// - Images: remote ones get loading="lazy", every one decoding="async"; eBay imageser URLs are
//   unwrapped to the image they wrap. cid: references are kept as they are (body storage embeds
//   inline parts before sanitizing).
// - CSS: inline styles pass sanitize-html's CSS parser (unparseable ones go). In <style> text,
//   every remote url() and image-set() URL written plainly (http, https, protocol-relative) is
//   parked at store time: kept inside an inert `data:,plimail-remote,<percent-encoded URL>`, which
//   loads nothing, for serve time to block or proxy; remote @imports are dropped. IE
//   expression(), behavior, -moz-binding and javascript:/vbscript: in CSS are neutralized. <style> text is sealed: `</style` and `<style`
//   inside it become `<\/style` and `<\style`, and `<!--` a space. NUL is removed from the input
//   first. Nothing after the sanitizer deletes characters inside the body: storage markers are read
//   and removed only where they are written (light-only first, dark style and cid marker last).
// - Local URLs (./localUrls.ts): in <img src>, srcset, background attributes, inline styles and
//   <style> text only absolute http(s), cid: and data: stay. A relative or otherwise local
//   reference (`image?u=…`, `/\host`, `#x`) goes, since the page showing the body is Plimail
//   itself; a protocol-relative one is written as https. CSS that would still load a local URL
//   once its escapes are decoded and comments skipped is dropped whole. The composer's
//   `/api/signature-images/<uuid>` path stays (a draft shows its signature images by it).
// - Dark mode: @media (prefers-color-scheme: dark) blocks move into one switched-off
//   <style data-mf-dark-scheme media="not all"> at the end; [data-og*] Outlook rules,
//   color-scheme declarations and filter: invert() are removed; a message asking to stay light
//   (meta color-scheme or CSS "only light") is marked <!--mf-light-only--> with no dark CSS.
// - Draft mode (preserveDraftSignature): <div data-plimail-signature> is kept, <style> is not.
//
// - Remote is decided as the browser decides (stricter than the old backend, which matched text as
//   written): CSS escapes are decoded and comments skipped before url(), image-set(), @import and
//   function names are recognized (./cssTokens.ts), a url( closed by the end of the text counts,
//   and every URL is classified by WHATWG parsing (./remoteUrl.ts: `\` as `/` for http(s), tabs and
//   line breaks dropped, C0 and spaces trimmed, any case, `//host`, `http:host`). In <style> text,
//   a URL that is remote only once decoded or parsed is emptied at store time, never parked.
//
// Serve time, on the stored body, never written back:
// - blockRemoteImages: remote <img src> becomes a gray SVG placeholder sized from the image's
//   width/height (600x200 by default); a srcset with a remote candidate is removed; a remote
//   background attribute is blanked; url()/image-set() URLs become data:, and remote @imports go.
//   A parked URL counts as the remote URL it holds, here and in proxyRemoteImages (which proxies
//   it under the parked value as its reference) and remoteImageRefs.
//   The body route reports `hasBlockedRemoteImages` when this changed anything, which is what
//   drives the reader's "load images" button.
// - proxyRemoteImages: every remote reference goes through the image proxy (the caller builds the
//   URL from the reference as written), except open-tracking images (2x2 px or less, or a known
//   tracking address), which become a transparent GIF and are counted.
// - stripTrackingLinks (./trackingLinks.ts): known click-tracking query parameters (utm_*, gclid,
//   fbclid, mc_eid, _hsenc, mkt_tok, ...) are removed from every <a href>, the rest of the href kept
//   as written. The body route reports `trackersBlocked`: the distinct open-tracking images (blocked
//   or replaced, see above) plus the links changed, with the split in `trackersBlockedByKind`.
// - dropLocalImageRefs: the local-URL rule above applied to a body stored before it (a
//   protocol-relative reference stays, for blocking or proxying). The body routes run it before
//   either pass above, on the whole stored body, dark-scheme CSS included.
// - splitDarkScheme: the stored body back as { html, darkCss, lightOnly }.
//
// Composed bodies and signatures (sanitizeComposeBody, sanitizeSignature): a smaller tag set, no
// <style>, https/mailto/tel/sms/cid links opening in a new tab, https or data: images only.
export { sanitizeComposeBody, sanitizeSignature } from './compose.ts';
export { sealStyleText } from './css.ts';
export {
  DARK_SCHEME_STYLE_ATTR,
  type DarkSchemeParts,
  LIGHT_ONLY_MARKER,
  splitDarkScheme,
  withoutDarkScheme,
} from './darkScheme.ts';
export { normalizeHref, type SanitizeEmailOptions, sanitizeEmail, stripEmailHead } from './email.ts';
export { dropLocalImageRefs } from './localUrls.ts';
export {
  blockedImagePlaceholder,
  blockRemoteImages,
  hasRemoteImages,
  isTrackingUrl,
  proxyRemoteImages,
  remoteImageRefs,
  TRACKER_REPLACEMENT,
  trackerImageCount,
} from './remoteImages.ts';
export { stripTrackingLinks, withoutTrackingParams } from './trackingLinks.ts';
