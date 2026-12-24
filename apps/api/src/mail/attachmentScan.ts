// "Analysé par Plimail": what one attachment's name and bytes say about it (specs/api/mail-read.md
// #mailgetattachmentscan). Pure functions; attachmentScanner.ts fetches the bytes and caches the verdicts.
// A heuristic, not an antivirus: it reads names, magic bytes and container headers, never runs anything.
import type { AttachmentScanReason, AttachmentScanVerdict } from '@plimail/contract';
import { BLOCK_EXTENSIONS, WARN_EXTENSIONS } from '@plimail/imap/riskyExtensions';
import {
  isOle,
  isPdf,
  isProgram,
  isRar,
  isSevenZip,
  isZip,
  oleHasMacros,
  oleIsEncryptedPackage,
  pdfHasActions,
  rarEncrypted,
  sevenZipEncrypted,
  startsWith,
  trimNameEnd,
  zipEntries,
} from './scanFormats.ts';

/** In the contract's order, so the same file always lists its reasons the same way. */
const ORDER: readonly AttachmentScanReason[] = [
  'dangerousExtension',
  'riskyExtension',
  'doubleExtension',
  'hiddenName',
  'typeMismatch',
  'executableContent',
  'macros',
  'encryptedArchive',
  'encryptedDocument',
  'archiveExecutable',
  'pdfScript',
];

const DANGER: ReadonlySet<AttachmentScanReason> = new Set([
  'dangerousExtension',
  'doubleExtension',
  'executableContent',
  'archiveExecutable',
]);

// Bidirectional controls and marks: they reorder what follows them on screen, never in the file name.
const BIDI = /[؜‎‏‪-‮⁦-⁩]/g;

/** What a disguised program pretends to be: documents, images, media and archives people open without a thought. */
const DECOY_EXTENSIONS: ReadonlySet<string> = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'txt',
  'csv',
  'jpg',
  'jpeg',
  'png',
  'gif',
  'bmp',
  'tif',
  'tiff',
  'webp',
  'heic',
  'mp3',
  'mp4',
  'wav',
  'mov',
  'avi',
  'zip',
  'rar',
  '7z',
]);

const MACRO_EXTENSIONS: ReadonlySet<string> = new Set([
  'docm',
  'dotm',
  'xlsm',
  'xltm',
  'xlam',
  'pptm',
  'potm',
  'ppam',
  'ppsm',
  'sldm',
]);

/** Programs by name that a BLOCK extension does not list: their bytes being a program is no news. */
const NATIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  'sys',
  'drv',
  'ocx',
  'efi',
  'so',
  'dylib',
  'bin',
  'o',
  'out',
  'elf',
  'axf',
  'prx',
  'ko',
  'node',
  'bundle',
]);

const OOXML_EXTENSIONS: ReadonlySet<string> = new Set([
  'docx',
  'docm',
  'dotx',
  'dotm',
  'xlsx',
  'xlsm',
  'xltx',
  'xltm',
  'xlam',
  'pptx',
  'pptm',
  'potx',
  'potm',
  'ppsx',
  'ppsm',
  'ppam',
  'sldx',
  'sldm',
]);

const ZIP_EXTENSIONS: ReadonlySet<string> = new Set([
  ...OOXML_EXTENSIONS,
  'zip',
  'odt',
  'ods',
  'odp',
  'odg',
  'epub',
  'jar',
  'apk',
]);
const OLE_EXTENSIONS: ReadonlySet<string> = new Set(['doc', 'dot', 'xls', 'xlt', 'ppt', 'pps', 'pot', 'msg']);

/** The magic bytes each extension promises. An extension not listed promises nothing. */
const MAGIC: ReadonlyMap<string, (b: Uint8Array) => boolean> = new Map<string, (b: Uint8Array) => boolean>([
  ['pdf', isPdf],
  ...[...ZIP_EXTENSIONS].map((ext) => [ext, isZip] as const),
  ...[...OLE_EXTENSIONS].map((ext) => [ext, isOle] as const),
  ['png', (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ['jpg', (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  ['jpeg', (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  ['gif', (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38])],
  ['rar', isRar],
  ['7z', isSevenZip],
  ['gz', (b) => startsWith(b, [0x1f, 0x8b])],
]);

export type ScanResult = {
  verdict: AttachmentScanVerdict;
  reasons: AttachmentScanReason[];
  scanned: boolean;
};

/** The name without direction controls, and without the spaces and dots Windows drops at its end. */
function cleanName(filename: string): string {
  const base = filename.replace(BIDI, '').split(/[/\\]/).pop() ?? '';
  return trimNameEnd(base);
}

/** The last extension, lower case, or '' when there is none. */
function lastExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** What the name alone says. */
export function nameReasons(filename: string): AttachmentScanReason[] {
  const reasons: AttachmentScanReason[] = [];
  const name = cleanName(filename);
  const ext = lastExtension(name);
  if (filename.replace(BIDI, '') !== filename) reasons.push('hiddenName');
  if (BLOCK_EXTENSIONS.has(ext)) reasons.push('dangerousExtension');
  else if (WARN_EXTENSIONS.has(ext)) reasons.push('riskyExtension');
  if (MACRO_EXTENSIONS.has(ext)) reasons.push('macros');
  if (BLOCK_EXTENSIONS.has(ext) || WARN_EXTENSIONS.has(ext)) {
    // `facture.pdf.exe`, `facture.pdf      .exe`, `facture.pdf..exe`: the padding pushes the real end out of sight.
    const before = trimNameEnd(name.slice(0, name.lastIndexOf('.')));
    if (DECOY_EXTENSIONS.has(lastExtension(before))) reasons.push('doubleExtension');
  }
  return reasons;
}

/** What the bytes say, given the name they came with. */
export function contentReasons(filename: string, b: Uint8Array): AttachmentScanReason[] {
  const reasons: AttachmentScanReason[] = [];
  if (b.byteLength === 0) return reasons;
  const ext = lastExtension(cleanName(filename));
  const program = isProgram(b);
  if (program && !BLOCK_EXTENSIONS.has(ext) && !NATIVE_EXTENSIONS.has(ext)) reasons.push('executableContent');

  const expected = MAGIC.get(ext);
  if (OOXML_EXTENSIONS.has(ext) && isOle(b) && oleIsEncryptedPackage(b)) reasons.push('encryptedDocument');
  else if (expected && !expected(b) && !program) reasons.push('typeMismatch');

  // Not only bytes that start as a ZIP: one appended to something else (a self-extractor, a PDF) opens too.
  for (const entry of zipEntries(b)?.entries ?? []) {
    if (entry.encrypted) reasons.push('encryptedArchive');
    if (/(^|\/)vbaproject\.bin$/i.test(entry.name)) reasons.push('macros');
    if (ext !== 'epub' && BLOCK_EXTENSIONS.has(lastExtension(cleanName(entry.name))))
      reasons.push('archiveExecutable');
  }
  if (isOle(b)) {
    if (oleHasMacros(b)) reasons.push('macros');
  } else if (isRar(b)) {
    if (rarEncrypted(b)) reasons.push('encryptedArchive');
  } else if (isSevenZip(b)) {
    if (sevenZipEncrypted(b)) reasons.push('encryptedArchive');
  } else if (isPdf(b) && pdfHasActions(b)) {
    reasons.push('pdfScript');
  }
  return reasons;
}

export function verdictOf(reasons: readonly AttachmentScanReason[]): AttachmentScanVerdict {
  if (reasons.some((r) => DANGER.has(r))) return 'danger';
  return reasons.length > 0 ? 'warn' : 'ok';
}

/** The scan of one attachment; `bytes` null when they were not read (the name is then all there is). */
export function scanAttachment(filename: string, bytes: Uint8Array | null): ScanResult {
  const found = new Set([...nameReasons(filename), ...(bytes ? contentReasons(filename, bytes) : [])]);
  const reasons = ORDER.filter((r) => found.has(r));
  return { verdict: verdictOf(reasons), reasons, scanned: bytes !== null };
}
