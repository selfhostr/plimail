// The sender's dark design, kept aside in the stored body. This is a storage format: the old
// backend writes and reads the same `messages.body_html`, so both markers below must stay byte
// for byte what they are.
//
//   <!--mf-light-only-->                          first in the body when the sender asked to stay
//                                                 light; the body then carries no dark CSS
//   <style data-mf-dark-scheme media="not all">…  last in the body: every @media
//                                                 (prefers-color-scheme: dark) block, switched off
//
// The body route sends them apart (splitDarkScheme), so the HTML a reply or forward reuses is the
// email alone and the frame applies the dark CSS only when it shows the message dark.
import {
  dropColorScheme,
  dropInvertFilters,
  dropOutlookDarkRules,
  LIGHT_ONLY,
  mapStyleBlocks,
  sealStyleText,
  takeDarkMediaBlocks,
} from './css.ts';

export const DARK_SCHEME_STYLE_ATTR = 'data-mf-dark-scheme';
export const LIGHT_ONLY_MARKER = '<!--mf-light-only-->';
const DARK_STYLE_OPEN = `<style ${DARK_SCHEME_STYLE_ATTR} media="not all">`;
const STYLE_CLOSE = '</style>';

// The clean-up every style block gets, and the moved dark CSS again once it is collected, so an
// invert() inside it cannot flip the colors back when it is switched on.
const cleanDarkCss = (css: string, flags: { lightOnly: boolean }): string =>
  dropInvertFilters(dropColorScheme(dropOutlookDarkRules(css), flags));

// Whether the raw message asks to stay light in <meta name="color-scheme"> (or the older
// supported-color-schemes). Each <meta is read only up to its own `>`.
export function declaresLightOnly(html: string): boolean {
  const meta = /<meta\b/gi;
  for (let m = meta.exec(html); m; m = meta.exec(html)) {
    const end = html.indexOf('>', meta.lastIndex);
    if (end === -1) return false;
    const tag = html.slice(m.index, end);
    if (/\bname\s*=\s*["']?(?:color-scheme|supported-color-schemes)\b/i.test(tag) && LIGHT_ONLY.test(tag))
      return true;
    meta.lastIndex = end;
  }
  return false;
}

// Store time, on sanitized HTML: dark @media blocks moved into the switched-off style at the end,
// Outlook dark rules, color-scheme and invert() removed, and the light-only marker written when the
// raw message (`lightOnly`) or its CSS asked for it.
export function setDarkSchemeAside(html: string, lightOnly: boolean): string {
  const flags = { lightOnly };
  const moved: string[] = [];
  const out = mapStyleBlocks(html, (css) => cleanDarkCss(takeDarkMediaBlocks(css, moved), flags));
  if (flags.lightOnly) return LIGHT_ONLY_MARKER + out;
  if (moved.length === 0) return out;
  const darkCss = cleanDarkCss(moved.join('\n'), { lightOnly: false });
  return `${out}${DARK_STYLE_OPEN}${sealStyleText(darkCss)}${STYLE_CLOSE}`;
}

export interface DarkSchemeParts {
  html: string;
  darkCss: string | null;
  lightOnly: boolean;
}

// A stored body read back as its three parts. Each part is recognized only where
// setDarkSchemeAside writes it: the marker as the very start, the dark style as the very end. So
// reading them back only cuts at the ends and never joins two pieces of the email, and an email's
// own text cannot fake either: sealing turned any `<style` and `<!--` in its CSS into something else.
export function splitDarkScheme(stored: string): DarkSchemeParts {
  const lightOnly = stored.startsWith(LIGHT_ONLY_MARKER);
  let html = lightOnly ? stored.slice(LIGHT_ONLY_MARKER.length) : stored;
  let darkCss: string | null = null;
  const start = html.lastIndexOf(DARK_STYLE_OPEN);
  const end = start === -1 ? -1 : html.indexOf(STYLE_CLOSE, start);
  if (end !== -1 && end + STYLE_CLOSE.length === html.length) {
    darkCss = html.slice(start + DARK_STYLE_OPEN.length, end) || null;
    html = html.slice(0, start);
  }
  return { html, darkCss: lightOnly ? null : darkCss, lightOnly };
}

// The stored body as a plain email again, for HTML that leaves Plimail (forwarding rules).
export const withoutDarkScheme = (stored: string): string => splitDarkScheme(stored).html;
