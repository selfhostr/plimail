import type { Shape } from '../../../i18n/core.ts';
import type { scanText as fr } from './strings.ts';

export const scanText: Shape<typeof fr> = {
  label: 'Analysed by Plimail',
  infoButton: 'About the attachment analysis',
  scanInfo:
    'Plimail checks the name and content of each attachment on your server: disguised programs, fake extensions, macros, encrypted archives, PDFs with JavaScript. Nothing leaves the server. It is an automatic analysis, not an antivirus: a file without a warning is not necessarily safe.',
  verdict: {
    ok: 'No risk found',
    warn: 'Check before opening',
    danger: 'Dangerous',
  },
  notScanned: 'Content not analysed: only the name was checked.',
  advice: 'Only open it if you were expecting this file from this sender.',
  reasons: {
    dangerousExtension: 'Executable file',
    riskyExtension: 'File type that can contain code',
    doubleExtension: 'Double extension: the real type is hidden',
    hiddenName: 'Misleading name: invisible characters change its meaning',
    typeMismatch: 'The content does not match the extension',
    executableContent: 'Program disguised as a document',
    macros: 'Document with macros',
    encryptedArchive: 'Encrypted archive: its content could not be analysed',
    encryptedDocument: 'Password-protected document: its content could not be analysed',
    archiveExecutable: 'Archive containing a program',
    pdfScript: 'PDF with JavaScript or an automatic action',
  },
  badge: (verdict: string, reasons: string) => (reasons ? `${verdict}: ${reasons}` : verdict),
};
