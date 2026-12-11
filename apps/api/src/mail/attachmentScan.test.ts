// "Analysé par Plimail" on tiny files built in code (scanFixtures.ts): one test per reason, each failing
// without its detector, the clean files that must stay quiet, and the verdict rules.
import { describe, expect, it } from 'vitest';
import { scanAttachment, verdictOf } from './attachmentScan.ts';
import {
  cleanPdf,
  concat,
  docx,
  linuxProgram,
  ole,
  pdf,
  pdfWithObjectStream,
  png,
  rar4EncryptedFile,
  rar5EncryptedFile,
  rar5EncryptedHeaders,
  rar5Plain,
  sevenZip,
  windowsProgram,
  zip,
} from './scanFixtures.ts';

const reasons = (name: string, bytes: Uint8Array | null) => scanAttachment(name, bytes).reasons;

describe('clean files', () => {
  it.each([
    ['rapport.pdf', cleanPdf()],
    ['photo.png', png()],
    ['contrat.docx', docx()],
    ['notes.txt', concat('plain words\n')],
    ['empty.pdf', new Uint8Array(0)],
    [
      'archive.zip',
      zip([
        { name: 'a.txt', data: 'a' },
        { name: 'dir/b.pdf', data: '%PDF-' },
      ]),
    ],
    ['old.doc', ole('WordDocument')],
    ['backup.rar', rar5Plain()],
    ['backup.7z', sevenZip([0x03, 0x01, 0x01, 0x00])],
  ])('%s is ok', (name, bytes) => {
    expect(scanAttachment(name, bytes)).toEqual({ verdict: 'ok', reasons: [], scanned: true });
  });
});

describe('the name', () => {
  it('dangerousExtension: a program or script by its last extension, padding at the end ignored', () => {
    expect(reasons('setup.exe', null)).toEqual(['dangerousExtension']);
    expect(reasons('script.JS', null)).toEqual(['dangerousExtension']);
    expect(reasons('invoice.scr. . ', null)).toEqual(['dangerousExtension']);
    expect(reasons('exe', null)).toEqual([]);
  });

  it('riskyExtension: a document that can carry script', () => {
    expect(reasons('page.html', null)).toEqual(['riskyExtension']);
    expect(reasons('logo.svg', null)).toEqual(['riskyExtension']);
  });

  it('doubleExtension: a document extension right before a risky one, with or without padding', () => {
    expect(reasons('facture.pdf.exe', null)).toEqual(['dangerousExtension', 'doubleExtension']);
    expect(reasons('facture.pdf          .exe', null)).toEqual(['dangerousExtension', 'doubleExtension']);
    expect(reasons('facture.PDF...exe', null)).toEqual(['dangerousExtension', 'doubleExtension']);
    expect(reasons('relevé.pdf.html', null)).toEqual(['riskyExtension', 'doubleExtension']);
    // A dot in a name is not a second extension.
    expect(reasons('v1.2.exe', null)).toEqual(['dangerousExtension']);
    expect(reasons('rapport.final.pdf', null)).toEqual([]);
  });

  it('hiddenName: direction controls, and the extension they hide', () => {
    expect(reasons('photo‮gpj.exe', null)).toEqual(['dangerousExtension', 'hiddenName']);
    expect(reasons('fac⁧ture⁩.pdf', null)).toEqual(['hiddenName']);
  });

  it('macros by the extension', () => {
    expect(reasons('releve.docm', null)).toEqual(['riskyExtension', 'macros']);
    expect(reasons('budget.xlsm', docx())).toEqual(['riskyExtension', 'macros']);
  });
});

describe('the bytes', () => {
  it('typeMismatch: a .pdf that is not %PDF, a .docx that is not a ZIP, a .png that is not a PNG', () => {
    expect(reasons('rapport.pdf', concat('<html>hello</html>'))).toEqual(['typeMismatch']);
    expect(reasons('contrat.docx', concat('just text'))).toEqual(['typeMismatch']);
    expect(reasons('photo.png', cleanPdf())).toEqual(['typeMismatch']);
    // An old binary .doc renamed .docx is not encrypted: it is just not what it says.
    expect(reasons('contrat.docx', ole('WordDocument'))).toEqual(['typeMismatch']);
  });

  it('accepts %PDF- after a little junk, as readers do', () => {
    expect(reasons('rapport.pdf', concat('\r\n\r\n', cleanPdf()))).toEqual([]);
  });

  it('executableContent: a program under a name that is not one', () => {
    expect(scanAttachment('rapport.pdf', windowsProgram())).toEqual({
      verdict: 'danger',
      reasons: ['executableContent'],
      scanned: true,
    });
    expect(reasons('notes.txt', linuxProgram())).toEqual(['executableContent']);
    expect(reasons('photo', windowsProgram())).toEqual(['executableContent']);
    // Named as the program it is: the extension already says it.
    expect(reasons('setup.exe', windowsProgram())).toEqual(['dangerousExtension']);
    expect(reasons('libfoo.so', linuxProgram())).toEqual([]);
    // "MZ" alone is two letters, not a program.
    expect(reasons('notes.txt', concat('MZ is a postcode', new Array(80).fill(0x20)))).toEqual([]);
  });

  it('macros: vbaProject.bin in an OOXML ZIP, _VBA_PROJECT in an OLE document', () => {
    expect(reasons('contrat.docx', docx([{ name: 'word/vbaProject.bin', data: 'x' }]))).toEqual(['macros']);
    expect(reasons('budget.xls', ole('Workbook', '_VBA_PROJECT_CUR'))).toEqual(['macros']);
    expect(reasons('lettre.doc', ole('WordDocument', 'Macros', '_VBA_PROJECT'))).toEqual(['macros']);
  });

  it('encryptedArchive: a ZIP entry with the encryption flag', () => {
    const b = zip([
      { name: 'a.txt', data: 'a' },
      { name: 'secret.pdf', data: 'xxxx', encrypted: true },
    ]);
    expect(scanAttachment('documents.zip', b)).toEqual({
      verdict: 'warn',
      reasons: ['encryptedArchive'],
      scanned: true,
    });
  });

  it('encryptedArchive: RAR 5 with encrypted headers or an encrypted file, RAR 4 with an encrypted file', () => {
    expect(reasons('docs.rar', rar5EncryptedHeaders())).toEqual(['encryptedArchive']);
    expect(reasons('docs.rar', rar5EncryptedFile())).toEqual(['encryptedArchive']);
    expect(reasons('docs.rar', rar4EncryptedFile())).toEqual(['encryptedArchive']);
  });

  it('encryptedArchive: a 7z whose header names the AES coder', () => {
    expect(reasons('docs.7z', sevenZip())).toEqual(['encryptedArchive']);
  });

  it('encryptedDocument: an OOXML name over an encrypted OLE container', () => {
    expect(reasons('salaires.xlsx', ole('EncryptionInfo', 'EncryptedPackage'))).toEqual([
      'encryptedDocument',
    ]);
  });

  it('archiveExecutable: a ZIP holding a program, however deep and however padded', () => {
    expect(scanAttachment('photos.zip', zip([{ name: 'a.jpg' }, { name: 'dir/photo.jpg.exe' }]))).toEqual({
      verdict: 'danger',
      reasons: ['archiveExecutable'],
      scanned: true,
    });
    expect(reasons('docs.zip', zip([{ name: 'invoice.js  ' }]))).toEqual(['archiveExecutable']);
    expect(reasons('docs.zip', zip([{ name: 'invoice.pdf' }]))).toEqual([]);
  });

  it('reads a ZIP with data before it (a self-extractor stub) and one without central directory', () => {
    expect(reasons('docs.zip', zip([{ name: 'run.bat' }], { prefix: 'stub stub stub' }))).toEqual([
      'typeMismatch',
      'archiveExecutable',
    ]);
    const whole = zip([
      { name: 'a.txt', data: 'abc' },
      { name: 'run.bat', data: 'x' },
    ]);
    const noDirectory = whole.subarray(
      0,
      whole.byteLength - 22 - (46 + 'a.txt'.length) - (46 + 'run.bat'.length),
    );
    expect(reasons('docs.zip', noDirectory)).toEqual(['archiveExecutable']);
  });

  it('pdfScript: /OpenAction, /JS, /AA, /Launch and /JavaScript, #xx escapes decoded', () => {
    expect(reasons('a.pdf', pdf('1 0 obj << /Type /Catalog /OpenAction 3 0 R >> endobj'))).toEqual([
      'pdfScript',
    ]);
    expect(reasons('a.pdf', pdf('3 0 obj << /S /J#61vaScript /JS (app.alert(1)) >> endobj'))).toEqual([
      'pdfScript',
    ]);
    expect(reasons('a.pdf', pdf('3 0 obj << /S /Java#53cript >> endobj'))).toEqual(['pdfScript']);
    expect(reasons('a.pdf', pdf('4 0 obj << /Type /Page /AA << /O 5 0 R >> >> endobj'))).toEqual([
      'pdfScript',
    ]);
    expect(reasons('a.pdf', pdf('5 0 obj << /S /Launch /F (cmd.exe) >> endobj'))).toEqual(['pdfScript']);
    // A longer name that starts the same is another name.
    expect(reasons('a.pdf', pdf('1 0 obj << /JSON 1 /AAB 2 /OpenActions 3 >> endobj'))).toEqual([]);
  });

  it('pdfScript: an action packed in a Flate object stream', () => {
    const b = pdfWithObjectStream('1 0 << /Type /Catalog /OpenAction 2 0 R >>');
    expect(reasons('a.pdf', b)).toEqual(['pdfScript']);
    expect(reasons('a.pdf', pdfWithObjectStream('1 0 << /Type /Catalog >>'))).toEqual([]);
  });
});

describe('verdict', () => {
  it('is danger for a program by name, content, archive entry or a disguise; warn for the rest', () => {
    expect(verdictOf([])).toBe('ok');
    for (const r of [
      'dangerousExtension',
      'doubleExtension',
      'executableContent',
      'archiveExecutable',
    ] as const)
      expect(verdictOf([r])).toBe('danger');
    for (const r of [
      'riskyExtension',
      'hiddenName',
      'typeMismatch',
      'macros',
      'encryptedArchive',
      'encryptedDocument',
      'pdfScript',
    ] as const)
      expect(verdictOf([r])).toBe('warn');
  });

  it('checks the name alone when the bytes were not read, and says so', () => {
    expect(scanAttachment('facture.pdf.exe', null)).toEqual({
      verdict: 'danger',
      reasons: ['dangerousExtension', 'doubleExtension'],
      scanned: false,
    });
    expect(scanAttachment('rapport.pdf', null)).toEqual({ verdict: 'ok', reasons: [], scanned: false });
  });
});

describe('untrusted input', () => {
  const samples = [
    zip([
      { name: 'a.txt', data: 'abc' },
      { name: 'run.exe', encrypted: true },
    ]),
    docx([{ name: 'word/vbaProject.bin' }]),
    rar5EncryptedFile(),
    rar4EncryptedFile(),
    sevenZip(),
    pdfWithObjectStream('<< /OpenAction 1 0 R >>'),
    windowsProgram(),
    ole('_VBA_PROJECT'),
  ];

  it('never throws on any truncation of the fixtures', () => {
    for (const s of samples)
      for (let n = 0; n <= s.byteLength; n++) {
        for (const name of ['x.zip', 'x.pdf', 'x.docx', 'x.rar'])
          expect(() => scanAttachment(name, s.subarray(0, n))).not.toThrow();
      }
  });

  it('never throws on corrupted bytes', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (const s of samples)
      for (let round = 0; round < 200; round++) {
        const b = Uint8Array.from(s);
        for (let k = 0; k < 4; k++) b[random() % b.byteLength] = random() & 0xff;
        expect(() => scanAttachment('x.zip', b)).not.toThrow();
      }
  });
});
