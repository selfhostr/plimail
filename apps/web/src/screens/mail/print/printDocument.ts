// The document the "Imprimer" action prints: only the message (its headers, then its sanitized body) on A4,
// not the page of the app. Pure strings, no imports, so that a plain Node script can build the same document.
//
// @page has no margin: the browser then has no room for its own header and footer (date, address, page
// numbers). The margins are the document's own: a table whose header and footer rows repeat on every page.

export type PrintHeader = {
  subject: string;
  /** Already formatted: "Name <address>". */
  from: string;
  to: string;
  cc: string;
  date: string;
  attachments: string[];
};

export type PrintLabels = { from: string; to: string; cc: string; date: string; attachments: string };

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The style of the sheet. The page margins come from the repeated gap rows and the side padding. */
export const PRINT_CSS = `
@page { size: A4; margin: 0 }
*, *::before, *::after { box-sizing: border-box }
html, body { margin: 0; padding: 0; background: #fff; color: #1f2329 }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact }
table.paper { width: 100%; border-collapse: collapse; table-layout: fixed }
table.paper > thead > tr > td > .gap, table.paper > tfoot > tr > td > .gap { height: 16mm }
table.paper > tbody > tr > td { padding: 0 18mm; vertical-align: top }
table.paper td { overflow-wrap: anywhere }
.head { margin: 0 0 6mm; padding-bottom: 4mm; border-bottom: 0.3mm solid #9aa0a6; break-inside: avoid; font: 10pt/1.45 "Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif }
.head h1 { margin: 0 0 3mm; font-size: 15pt; line-height: 1.25; font-weight: 600 }
.head dl { display: grid; grid-template-columns: max-content 1fr; gap: 1mm 5mm; margin: 0 }
.head dt { color: #5f6368 }
.head dd { margin: 0 }
.msg + .msg { margin-top: 10mm; padding-top: 6mm; border-top: 0.6mm solid #1f2329 }
.mail { font-size: 10.5pt; max-width: 100% }
.mail img, .mail video, .mail svg, .mail canvas { max-width: 100% !important; height: auto !important; break-inside: avoid }
.mail table { max-width: 100% !important }
.mail pre { white-space: pre-wrap; overflow-wrap: anywhere }
.mail blockquote, .mail tr, .mail li, .mail figure { break-inside: avoid }
.mail h1, .mail h2, .mail h3, .mail h4 { break-after: avoid }
.mail p { orphans: 3; widows: 3 }
.mail a { color: inherit; text-decoration: underline }
`;

function headBlock(header: PrintHeader, labels: PrintLabels): string {
  const row = (label: string, value: string) =>
    value ? `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>` : '';
  const meta = [
    row(labels.from, header.from),
    row(labels.to, header.to),
    row(labels.cc, header.cc),
    row(labels.date, header.date),
    row(labels.attachments, header.attachments.join(', ')),
  ].join('');
  return `<header class="head"><h1>${escapeHtml(header.subject)}</h1><dl>${meta}</dl></header>`;
}

function paper(title: string, css: string, body: string): string {
  return [
    `<!doctype html><html lang="${escapeHtml(document.documentElement.lang || 'fr')}"><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:">`,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${css}</style>`,
    `<style>${PRINT_CSS}</style>`,
    '</head><body>',
    '<table class="paper"><thead><tr><td><div class="gap"></div></td></tr></thead>',
    `<tbody><tr><td>${body}</td></tr></tbody>`,
    '<tfoot><tr><td><div class="gap"></div></td></tr></tfoot></table>',
    '</body></html>',
  ].join('');
}

/**
 * `renderedHtml` is the sanitized body, as the server renders it for the reading pane (light theme): its
 * own style rules and its body markup. A CSP in the document keeps it as inert as the reading pane's frame:
 * no script, nothing loaded from another origin.
 */
export function buildPrintDocument(
  header: PrintHeader,
  labels: PrintLabels,
  rendered: { css: string; html: string },
): string {
  return paper(
    header.subject,
    rendered.css,
    `${headBlock(header, labels)}<div class="mail">${rendered.html}</div>`,
  );
}

/** A whole conversation on the same sheet: each message under its own headers, oldest first. */
export function buildConversationDocument(
  subject: string,
  labels: PrintLabels,
  messages: { header: PrintHeader; rendered: { css: string; html: string } }[],
): string {
  const body = messages
    .map(
      (m) =>
        `<section class="msg">${headBlock({ ...m.header, subject: m.header.subject }, labels)}<div class="mail">${m.rendered.html}</div></section>`,
    )
    .join('');
  return paper(subject, messages.map((m) => m.rendered.css).join('\n'), body);
}

/** Splits the page of `mail.renderBody` into its style rules and its body markup. */
export function splitRendered(doc: Document): { css: string; html: string } {
  const css = [...doc.querySelectorAll('style')].map((el) => el.textContent ?? '').join('\n');
  return { css, html: doc.body?.innerHTML ?? '' };
}
