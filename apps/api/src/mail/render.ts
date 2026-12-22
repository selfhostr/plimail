// The page of mail.renderBody (specs/api/mail-read.md#mailrenderbody): the served body of mail.getBody,
// already sanitized, wrapped in a document of its own with the reading pane's base style. The route sends
// it with RENDER_BODY_CSP, so nothing in it can run a script, post a form or load from another origin.
import { RENDER_BODY_CSP, RENDER_BODY_FONT_PATH } from '@plimail/contract';

export type RenderTheme = 'dark' | 'light';

/** What the page needs from `serveBody`. */
export type RenderInput = { html: string | null; text: string | null; darkCss: string | null };

// Neither page paints a canvas of its own: the reading pane shows through, in its own theme tokens (the frame
// and the pane share one `color-scheme`, which is what keeps a browser from adding an opaque canvas of its own).
// The body is the app's background exactly, never a near-match grey.
const PALETTE: Record<RenderTheme, { background: string; color: string }> = {
  dark: { background: 'transparent', color: '#d4d7dc' },
  light: { background: 'transparent', color: '#1f2329' },
};

const FONT_STACK =
  '"Inter Variable",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ESCAPES[ch] as string);
}

/**
 * An email that paints its own colours (a `color`, a `bgcolor`, a `background`) was drawn for a white page: shown
 * on the dark one, its black text disappears. Without a dark design of its own it opens light (`lightOnly`),
 * and the reading pane's toggle shows it dark through an inversion (`renderDocument`).
 */
export function paintsItsOwnColors(html: string): boolean {
  return /\bcolor\s*[:=]|\bbgcolor\s*=|\bbackground(?:-color|-image)?\s*[:=]/i.test(html);
}

/**
 * `scheme` is what the page declares to the browser; it is `dark` for the inverted page too, drawn light and then
 * inverted: its canvas must match the dark pane around it, or the browser paints an opaque white one that the
 * inversion turns into a grey of its own.
 */
function baseStyle(theme: RenderTheme, scheme: RenderTheme, forceTransparent: boolean): string {
  const { background, color } = PALETTE[theme];
  return [
    `@font-face{font-family:"Inter Variable";font-style:normal;font-weight:100 900;font-display:swap;src:url(${RENDER_BODY_FONT_PATH}) format("woff2-variations"),url(${RENDER_BODY_FONT_PATH}) format("woff2")}`,
    `html{color-scheme:${scheme};background:${background}}`,
    ...(forceTransparent ? ['html,body{background:transparent!important}'] : []),
    `body{margin:0;font:15px/1.65 ${FONT_STACK};color:${color};-webkit-font-smoothing:antialiased;overflow-wrap:break-word}`,
    '.plimail-text{white-space:pre-wrap}',
  ].join('\n');
}

/**
 * What makes a light-drawn email readable on the dark page when it has no dark design of its own: the page
 * is drawn light, then inverted as a whole (hue kept), and the media are inverted back to their own colours.
 */
const INVERT = 'invert(.93) hue-rotate(180deg)';
const INVERTED_PAGE = [
  `html{filter:${INVERT}}`,
  `img,video,picture,svg,canvas,[style*="url("]{filter:${INVERT}}`,
].join('\n');

/**
 * Outlook's plain text puts a blank line, a line holding one space and another blank line between
 * paragraphs; drawn as they are, each paragraph sits under a gap of three lines. Lines of nothing but
 * spaces count as blank, and a run of blank lines shows as one.
 */
export function tidyText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/^[ \t\u00a0]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The whole document. `darkCss` is used with the dark theme only, and never when it could close its tag.
 * A dark request for an email that has colours of its own and no dark design inverts the light page: the
 * toggle of the reading pane must always be able to show an email dark, whatever colours it imposes.
 * `imageRoom`: the rules of `imageRoomCss`, ahead of the email's own.
 */
export function renderDocument(body: RenderInput, requested: RenderTheme, imageRoom = ''): string {
  const inverts =
    requested === 'dark' && !body.darkCss && body.html !== null && paintsItsOwnColors(body.html);
  const theme: RenderTheme = inverts ? 'light' : requested;
  const darkCss = theme === 'dark' && body.darkCss && !/<\/style/i.test(body.darkCss) ? body.darkCss : '';
  const content =
    body.html !== null && body.html !== ''
      ? body.html
      : body.text
        ? `<div class="plimail-text">${escapeHtml(tidyText(body.text))}</div>`
        : '';
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta name="color-scheme" content="${requested}"><meta name="referrer" content="no-referrer">`,
    `<style>${baseStyle(theme, requested, theme === 'dark')}${inverts ? `\n${INVERTED_PAGE}` : ''}</style>`,
    imageRoom ? `<style>${imageRoom}</style>` : '',
    darkCss ? `<style>${darkCss}</style>` : '',
    `</head><body>${content}</body></html>`,
  ].join('');
}

/** The headers of a 200 of mail.renderBody. */
export const RENDER_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': RENDER_BODY_CSP,
  'X-Content-Type-Options': 'nosniff',
  // no-transform: a proxy in front (Cloudflare's email obfuscation) must not rewrite the addresses of the mail into
  // "[email protected]"; its decoding script cannot run under this CSP, so the reader would only see the placeholder.
  'Cache-Control': 'private, no-store, no-transform',
  // The app's default is DENY; the reading pane frames this page from the same origin.
  'X-Frame-Options': 'SAMEORIGIN',
};
