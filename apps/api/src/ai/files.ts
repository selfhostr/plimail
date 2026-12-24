// The files a user gives to the assistant (specs/api/ai.md#files): kept as the composer's own uploads
// (send/uploads.ts: owner only, gone 24 hours after their last use), read in a worker (fileText.ts) and given to
// the model as data. What was read stays in memory for a while, so that a conversation about one file does not
// parse it again at each question.
import {
  AI_FILE_MAX_CHARS,
  AI_FILES_MAX_CHARS,
  type AiFile,
  type AiFileKind,
  type AiFileProblem,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { useUpload } from '../send/uploads.ts';
import { type FileText, fileText } from './fileText.ts';
import type { ChatImage } from './providers.ts';

const KEPT = 24;

export type OpenFile = { id: string; name: string; size: number; result: FileText };

export class AiFiles {
  private readonly db: Database;
  private readonly read: typeof fileText;
  private readonly kept = new Map<string, FileText>();

  constructor(db: Database, read: typeof fileText = fileText) {
    this.db = db;
    this.read = read;
  }

  /** Reads bytes just stored under `id`. */
  async readNew(userId: string, id: string, bytes: Uint8Array): Promise<FileText> {
    const result = await this.read(userId, bytes, AI_FILE_MAX_CHARS);
    // Busy is about the server at that moment, not about the file.
    if (result.ok || result.reason !== 'busy') {
      this.kept.set(id, result);
      for (const old of this.kept.keys()) {
        if (this.kept.size <= KEPT) break;
        this.kept.delete(old);
      }
    }
    return result;
  }

  /** The user's file, read; undefined when it is not theirs or is gone. Its owner is checked every time. */
  async open(userId: string, id: string, now: Date): Promise<OpenFile | undefined> {
    const row = await useUpload(this.db, userId, id, now, !this.kept.has(id));
    if (!row) return undefined;
    const known = this.kept.get(id);
    const result = known ?? (row.data ? await this.readNew(userId, id, row.data) : undefined);
    return result && { id, name: row.filename, size: row.size, result };
  }

  forget(ids: readonly string[]): void {
    for (const id of ids) this.kept.delete(id);
  }
}

/** What stops this file from being used, with this model: an image needs one that sees. */
export function problemOf(result: FileText, images: boolean): AiFileProblem | null {
  if (!result.ok) return result.reason;
  return result.kind === 'image' && !images ? 'no_images' : null;
}

export function fileView(
  f: { id: string; name: string; size: number },
  r: FileText,
  images: boolean,
): AiFile {
  const kind: AiFileKind | null = r.ok ? r.kind : null;
  return {
    id: f.id,
    name: f.name,
    size: f.size,
    kind,
    problem: problemOf(r, images),
    truncated: r.ok && r.kind !== 'image' && r.truncated,
    pages: r.ok && r.kind !== 'image' ? (r.pages ?? null) : null,
  };
}

const KIND: Record<AiFileKind, string> = {
  pdf: 'PDF',
  docx: 'Word document',
  xlsx: 'Workbook',
  text: 'Text',
  image: 'Image, joined to this message',
};

/** Said to the model, so that a file it cannot use is named in its answer and never passed over. */
export const PROBLEM: Record<AiFileProblem, string> = {
  unsupported: 'this kind of file cannot be read (PDF, Word .docx, Excel .xlsx, text and images can)',
  protected: 'it is protected by a password',
  no_text: 'it holds no text: a scan or a picture, most likely',
  broken: 'it is damaged or cannot be read',
  too_large: 'it is too large to be read',
  busy: 'the server is too busy to read it now',
  no_images: 'the model in use does not see images',
};

/** The files of a question as text for the model, each with its name, and the images that go beside. */
export function filesForModel(
  files: readonly OpenFile[],
  images: boolean,
): { texts: string[]; images: ChatImage[] } {
  let left = AI_FILES_MAX_CHARS;
  const pictures: ChatImage[] = [];
  const texts = files.map(({ name, result }) => {
    const problem = problemOf(result, images);
    const head = [`Name: ${name.replace(/\s+/g, ' ')}`];
    if (problem || !result.ok) {
      return [...head, `Could not be read: ${PROBLEM[problem ?? 'broken']}.`].join('\n');
    }
    if (result.kind === 'image') {
      pictures.push({ mime: result.mime, data: Buffer.from(result.bytes).toString('base64') });
      return [...head, `Kind: ${KIND.image}`].join('\n');
    }
    const text = result.text.slice(0, left);
    left -= text.length;
    const pages = result.pages === undefined ? '' : `, ${result.pages} pages`;
    head.push(`Kind: ${KIND[result.kind]}${pages}`);
    if (result.truncated || text.length < result.text.length) {
      head.push('Only the beginning of this file is given.');
    }
    return [...head, '', text].join('\n');
  });
  return { texts, images: pictures };
}
