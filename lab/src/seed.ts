import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { ImapFlow } from 'imapflow';
import { lab } from './constants.ts';
import { connect } from './imap.ts';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** Bare LF to CRLF; byte-safe for 8-bit content. */
function crlf(raw: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i] as number;
    if (b === 0x0a && raw[i - 1] !== 0x0d) out.push(0x0d);
    out.push(b);
  }
  return Buffer.from(out);
}

export async function loadFixtures(): Promise<{ name: string; raw: Buffer }[]> {
  const names = (await readdir(fixturesDir)).filter((n) => n.endsWith('.eml')).sort();
  return Promise.all(names.map(async (name) => ({ name, raw: crlf(await readFile(fixturesDir + name)) })));
}

/** A message with a ~5 MB binary attachment. Built on the fly so the repository stays small. */
export function bigAttachmentMessage(bytes = 5 * 1024 * 1024): Buffer {
  const b64 = randomBytes(bytes)
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');
  return Buffer.from(
    [
      'From: Big <big@example.test>',
      'To: u1@lab.test',
      'Subject: Five megabyte attachment',
      'Date: Mon, 01 Dec 2025 10:06:00 +0000',
      'Message-ID: <big-attachment@lab.test>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BIG"',
      '',
      '--BIG',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'See the attachment.',
      '--BIG',
      'Content-Type: application/octet-stream; name="blob.bin"',
      'Content-Disposition: attachment; filename="blob.bin"',
      'Content-Transfer-Encoding: base64',
      '',
      b64,
      '--BIG--',
      '',
    ].join('\r\n'),
  );
}

/** Message number `i` of the bulk folder: small, unique Message-ID, spread over a few senders. */
export function bulkMessage(i: number): Buffer {
  const day = new Date(Date.UTC(2025, 0, 1) + i * 60_000).toUTCString();
  return Buffer.from(
    [
      `From: Sender ${i % 50} <s${i % 50}@example.test>`,
      'To: u1@lab.test',
      `Subject: Bulk message ${i}`,
      `Date: ${day}`,
      `Message-ID: <bulk-${i}@lab.test>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      `Body of bulk message ${i}.`,
      '',
    ].join('\r\n'),
  );
}

/** Delete every message of a folder, creating the folder if needed. */
export async function emptyFolder(client: ImapFlow, path: string): Promise<void> {
  const exists = (await client.list()).some((m) => m.path === path);
  if (!exists) {
    await client.mailboxCreate(path);
    return;
  }
  const lock = await client.getMailboxLock(path);
  try {
    await client.messageDelete('1:*', { uid: false });
  } catch {
    // empty folder: nothing to delete
  } finally {
    lock.release();
  }
}

export interface SeedResult {
  inbox: number;
  bulk: number;
}

export interface SeedOptions {
  user?: string;
  /** Number of messages in the bulk folder. Zero skips it. */
  bulk?: number;
}

/** Reset INBOX and Bulk of a user, then fill them. Safe to run twice. */
export async function seed({ user = 'u1', bulk = lab.bulkCount }: SeedOptions = {}): Promise<SeedResult> {
  const client = await connect({ user });
  try {
    await emptyFolder(client, 'INBOX');
    const inbox = [...(await loadFixtures()).map((f) => f.raw), bigAttachmentMessage()];
    for (const raw of inbox) await client.append('INBOX', raw, []);
    if (bulk > 0) {
      await emptyFolder(client, lab.bulkFolder);
      await fillFolder(client, lab.bulkFolder, bulk);
    }
    return { inbox: inbox.length, bulk };
  } finally {
    await client.logout().catch(() => {});
  }
}

/** APPEND `count` small messages to `path`. */
export async function fillFolder(client: ImapFlow, path: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await client.append(path, bulkMessage(i), []);
}
