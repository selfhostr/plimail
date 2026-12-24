// Small files for the tests of the assistant's files: made here, so that what is in them is plain to read.
import { crc32, deflateRawSync } from 'node:zlib';

const bytes = (s: string) => new TextEncoder().encode(s);

/** A PDF with one line of text per page; an empty line is a page without text (a scan). */
export function pdfOf(pages: string[]): Uint8Array {
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  const font = 3 + pages.length * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    ...pages.flatMap((line, i) => {
      const draw = line
        ? `BT /F1 12 Tf 72 720 Td (${line.replace(/([()\\])/g, '\\$1')}) Tj ET`
        : '0 0 9 9 re f';
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
        `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`,
      ];
    }),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objects.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes(out);
}

/** A ZIP archive with its entries compressed, as office programs write them. */
export function buildZip(files: Array<{ name: string; content: Uint8Array }>): Uint8Array {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = deflateRawSync(file.content, { level: 6 });
    const crc = crc32(file.content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(file.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(file.content.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, ...central, end]));
}

export const docxOf = (body: string): Uint8Array =>
  buildZip([
    { name: '[Content_Types].xml', content: bytes('<Types/>') },
    { name: 'word/document.xml', content: bytes(`<w:document><w:body>${body}</w:body></w:document>`) },
  ]);

export const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** A ZIP of one entry whose header says it is small and whose data unfolds to `size` bytes. */
export function bombOf(name: string, size: number): Uint8Array {
  const raw = new Uint8Array(size);
  const packed = deflateRawSync(raw);
  const file = bytes(name);
  const head = (sig: number, central: boolean) => {
    const b = Buffer.alloc(central ? 46 : 30);
    b.writeUInt32LE(sig, 0);
    const o = central ? 6 : 4;
    b.writeUInt16LE(20, o);
    b.writeUInt16LE(8, o + 4);
    b.writeUInt32LE(crc32(raw.subarray(0, 0)), o + 10);
    b.writeUInt32LE(packed.length, o + 14);
    b.writeUInt32LE(100, o + 18);
    b.writeUInt16LE(file.length, o + 22);
    return b;
  };
  const local = Buffer.concat([head(0x04034b50, false), file, packed]);
  const central = Buffer.concat([head(0x02014b50, true), file]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return new Uint8Array(Buffer.concat([local, central, end]));
}
