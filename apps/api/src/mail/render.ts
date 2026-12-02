// The page of mail.renderBody (specs/api/mail-read.md#mailrenderbody): the served body of mail.getBody,
// already sanitized, wrapped in a document of its own with the reading pane's base style. The route sends
// it with RENDER_BODY_CSP, so nothing in it can run a script, post a form or load from another origin.
import { RENDER_BODY_CSP, RENDER_BODY_FONT_PATH } from '@plimail/contract';

export type RenderTheme = 'dark' | 'light';

/** What the page needs from `serveBody`. */
export type RenderInput = { html: string | null; text: string | null; darkCss: string | null };

const PALETTE: Record<RenderTheme, { background: string; color: string }> = {
  dark: { background: 'transparent', color: '#d4d7dc' },
  light: { background: '#ffffff', color: '#1f2329' },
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

function baseStyle(theme: RenderTheme): string {
  const { background, color } = PALETTE[theme];
  return [
    `@font-face{font-family:"Inter Variable";font-style:normal;font-weight:100 900;font-display:swap;src:url(${RENDER_BODY_FONT_PATH}) format("woff2-variations"),url(${RENDER_BODY_FONT_PATH}) format("woff2")}`,
    `html{color-scheme:${theme};background:${background}}`,
    `body{margin:0;font:15px/1.65 ${FONT_STACK};color:${color};-webkit-font-smoothing:antialiased;overflow-wrap:break-word}`,
    '.plimail-text{white-space:pre-wrap}',
  ].join('\n');
}

/** The whole document. `darkCss` is used with the dark theme only, and never when it could close its tag. */
export function renderDocument(body: RenderInput, theme: RenderTheme): string {
  const darkCss = theme === 'dark' && body.darkCss && !/<\/style/i.test(body.darkCss) ? body.darkCss : '';
  const content =
    body.html !== null && body.html !== ''
      ? body.html
      : body.text
        ? `<div class="plimail-text">${escapeHtml(body.text)}</div>`
        : '';
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta name="color-scheme" content="${theme}"><meta name="referrer" content="no-referrer">`,
    `<style>${baseStyle(theme)}</style>`,
    darkCss ? `<style>${darkCss}</style>` : '',
    `</head><body>${content}</body></html>`,
  ].join('');
}

/** The headers of a 200 of mail.renderBody. */
export const RENDER_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': RENDER_BODY_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
  // The app's default is DENY; the reading pane frames this page from the same origin.
  'X-Frame-Options': 'SAMEORIGIN',
};
