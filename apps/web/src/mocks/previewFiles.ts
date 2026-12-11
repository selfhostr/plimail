// The files of the attachment viewer's fixture mail (previewFixtures.ts), built here from text so that no binary is
// committed: a two-page PDF, a PNG, and a .docx, .xlsx and .pptx made of a few XML parts. The same bytes are served
// by the MSW handler and read by the unit tests.
import { makeZip } from '../screens/mail/preview/zipFixture.ts';

const enc = new TextEncoder();
const xml = (s: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`;

export const PNG_BYTES = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
);

/** A PDF of `pages` pages, each with a line of text, with a correct cross-reference table. */
export function pdfBytes(lines: string[]): Uint8Array {
  const objects: string[] = [];
  const kids = lines.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects.push('<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${kids}]/Count ${lines.length}>>`);
  const font = 3 + lines.length * 2;
  lines.forEach((line, i) => {
    const content = `BT /F1 28 Tf 72 300 Td (${line}) Tj ET`;
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 400]/Contents ${4 + i * 2} 0 R/Resources<</Font<</F1 ${font} 0 R>>>>>>`,
      `<</Length ${content.length}>>stream\n${content}\nendstream`,
    );
  });
  objects.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return enc.encode(out);
}

const CT = 'application/vnd.openxmlformats-officedocument';

export function docxBytes(): Uint8Array {
  const p = (text: string, style?: string, bold = false) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  return makeZip({
    '[Content_Types].xml': xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}.wordprocessingml.styles+xml"/></Types>`,
    ),
    '_rels/.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    ),
    'word/styles.xml': xml(
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
    ),
    'word/document.xml': xml(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Compte rendu de réunion', 'Heading1')}${p('Le projet avance comme prévu.')}${p('Décision prise : ', undefined, true)}${p('lancer la migration jeudi.')}<w:tbl><w:tr>${cell('Tâche')}${cell('Responsable')}</w:tr><w:tr>${cell('Migration')}${cell('Noé')}</w:tr></w:tbl></w:body></w:document>`,
    ),
  });
}

const cellXml = (ref: string, v: string | number) =>
  typeof v === 'number'
    ? `<c r="${ref}"><v>${v}</v></c>`
    : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
const sheetXml = (rows: (string | number)[][]) =>
  xml(
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (r, i) =>
          `<row r="${i + 1}">${r.map((v, j) => cellXml(`${String.fromCharCode(65 + j)}${i + 1}`, v)).join('')}</row>`,
      )
      .join('')}</sheetData></worksheet>`,
  );

export function xlsxBytes(): Uint8Array {
  return makeZip({
    '[Content_Types].xml': xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${CT}.spreadsheetml.worksheet+xml"/></Types>`,
    ),
    '_rels/.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': xml(
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Ventes" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': sheetXml([
      ['Produit', 'Quantité', 'Prix'],
      ['Thé vert', 12, 4.5],
      ['Café', 30, 7.2],
      ['Chocolat', 8, 5.9],
    ]),
    'xl/worksheets/sheet2.xml': sheetXml([['Remarque'], ['Chiffres du premier trimestre']]),
  });
}

export function pptxBytes(): Uint8Array {
  const slide = (...lines: string[]) =>
    xml(
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${lines
        .map((l) => `<p:sp><p:txBody><a:p><a:r><a:t>${l}</a:t></a:r></a:p></p:txBody></p:sp>`)
        .join('')}</p:spTree></p:cSld></p:sld>`,
    );
  return makeZip({
    'ppt/presentation.xml': xml(
      '<p:presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
    ),
    'ppt/_rels/presentation.xml.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="t" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="t" Target="slides/slide2.xml"/></Relationships>',
    ),
    'ppt/slides/slide1.xml': slide('Bilan du trimestre', 'Trois points à retenir'),
    'ppt/slides/slide2.xml': slide('Prochaines étapes', 'Migration jeudi', 'Revue vendredi'),
  });
}

/** A mail whose HTML tries to run script, load a remote image and show a cid: image. */
export const EML_TEXT = `From: Sophie Martin <sophie@example.com>
To: noe@example.com
Subject: =?UTF-8?Q?Re=CC=81union_jeudi?=
Date: Tue, 1 Dec 2026 10:00:00 +0100
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8

<p>Bonjour Noé, la réunion est <b>jeudi</b>.</p>
<script>window.parent.__pwned = 1</script>
<img src="x" onerror="window.parent.__pwned = 2">
<img src="https://tracker.example.com/pixel.gif">
<a href="javascript:window.parent.__pwned=3">piège</a>
<p>À jeudi !</p>
`;

export type PreviewFile = { type: string; bytes: Uint8Array };

export const CSV_TEXT = 'Nom;Ville;Âge\nAda;Zürich;36\nGrace;Genève;85\n007;Lausanne;1e3\n';
export const TXT_TEXT = 'Notes de la réunion\n\nPremier point : le budget.\nSecond point : le calendrier.\n';
export const MD_TEXT = '# Plan\n\nUne **liste** :\n\n- un\n- deux\n\n[Plimail](https://example.com)\n';

export const previewFiles: Record<string, PreviewFile> = {
  'rapport.pdf': { type: 'application/pdf', bytes: pdfBytes(['Page un', 'Page deux']) },
  'photo.png': { type: 'image/png', bytes: PNG_BYTES },
  'compte-rendu.docx': { type: `${CT}.wordprocessingml.document`, bytes: docxBytes() },
  'ventes.xlsx': { type: `${CT}.spreadsheetml.sheet`, bytes: xlsxBytes() },
  'export.csv': { type: 'text/csv', bytes: enc.encode(CSV_TEXT) },
  'notes.txt': { type: 'text/plain', bytes: enc.encode(TXT_TEXT) },
  'plan.md': { type: 'text/markdown', bytes: enc.encode(MD_TEXT) },
  'invitation.eml': { type: 'message/rfc822', bytes: enc.encode(EML_TEXT) },
  'bilan.pptx': { type: `${CT}.presentationml.presentation`, bytes: pptxBytes() },
  'casse.pdf': { type: 'application/pdf', bytes: enc.encode('not a pdf') },
};
