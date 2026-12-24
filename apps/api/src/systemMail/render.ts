// One mail, written once and sent as text and as HTML. No image, no remote file, no tracked link: the HTML holds the
// words of the text and nothing else. Tables and attributes rather than CSS where Outlook for Windows (which draws with
// Word) needs them; the colours follow a dark theme where the client allows it, and stay readable where it inverts them.
import type { MailLanguage } from './language.ts';

export type MailParts = {
  subject: string;
  /** First in the mail, alone at the end of its line and in a box of its own: easy to see and to copy. */
  code?: { label: string; value: string };
  /** The first paragraphs. */
  intro: string[];
  link?: { label: string; url: string };
  /** The paragraphs after the link. */
  outro?: string[];
};

export type RenderedMail = { subject: string; text: string; html: string };

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const FONT = 'font-family:Arial,Helvetica,sans-serif';
const P = `margin:0 0 16px;${FONT};font-size:16px;line-height:24px;color:#1a1a1a`;

/** Typographic spaces, before a colon in French: French text must not break there, and the text keeps them too. */
export function renderMail(lang: MailLanguage, m: MailParts): RenderedMail {
  const colon = lang === 'fr' ? '\u00a0:' : ':';
  const text = [
    ...(m.code ? [`${m.code.label}${colon} ${m.code.value}`] : []),
    ...m.intro,
    ...(m.link ? [`${m.link.label}${colon}\n${m.link.url}`] : []),
    ...(m.outro ?? []),
  ].join('\n\n');

  const p = (s: string) => `<p class="t" style="${P}">${escapeHtml(s)}</p>`;
  const code = m.code
    ? `${p(`${m.code.label}${colon}`)}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px"><tr><td class="c" bgcolor="#f2f2f2" style="padding:14px 22px;background-color:#f2f2f2;color:#1a1a1a;font-family:Consolas,Menlo,'Courier New',monospace;font-size:30px;line-height:36px;font-weight:bold">${escapeHtml(m.code.value)}</td></tr></table>`
    : '';
  const url = m.link ? escapeHtml(m.link.url) : '';
  const link = m.link
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 16px"><tr><td class="b" bgcolor="#1a1a1a" style="background-color:#1a1a1a"><a class="ba" href="${url}" style="display:inline-block;padding:12px 22px;${FONT};font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none">${escapeHtml(m.link.label)}</a></td></tr></table>
<p class="m" style="margin:0 0 24px;${FONT};font-size:13px;line-height:18px;color:#5c5c5c;word-break:break-all"><a class="m" href="${url}" style="color:#5c5c5c">${url}</a></p>`
    : '';
  const html = `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(m.subject)}</title>
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (prefers-color-scheme:dark){
.bg{background-color:#161616!important}
.t{color:#ececec!important}
.m{color:#a8a8a8!important}
.c{background-color:#2a2a2a!important;color:#ffffff!important}
.b{background-color:#ececec!important}
.ba{color:#161616!important}
}
</style>
</head>
<body class="bg" bgcolor="#ffffff" style="margin:0;padding:0;background-color:#ffffff">
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="background-color:#ffffff"><tr><td align="center" style="padding:32px 16px">
<!--[if mso]><table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px"><tr><td align="left">
${[code, ...m.intro.map(p), link, ...(m.outro ?? []).map(p)].filter(Boolean).join('\n')}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>
`;
  return { subject: m.subject, text, html };
}
