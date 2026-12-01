import { randomBytes } from 'node:crypto';

export interface DownloadedText {
  type: string;
  /** UTF-8: imapflow's `download` already undoes the transfer encoding AND converts the charset. */
  bytes: Uint8Array;
}

const wrap76 = (b64: string): string => b64.replace(/.{76}/g, '$&\r\n');

/**
 * Rebuilds a small MIME message from just the body parts that were downloaded, so `parseMessage` reads their
 * parsing and the text/HTML alternatives work as they would on the whole message without the attachments travelling.
 */
export function assembleBodyMessage(parts: DownloadedText[]): Uint8Array {
  const boundary = `plimail-${randomBytes(12).toString('hex')}`;
  const one = (p: DownloadedText) =>
    `Content-Type: ${p.type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(Buffer.from(p.bytes).toString('base64'))}\r\n`;
  let raw = 'MIME-Version: 1.0\r\n';
  if (parts.length === 1 && parts[0]) {
    raw += one(parts[0]);
  } else {
    // One plain and one HTML part are alternatives of each other, not two bodies to join.
    const alternatives = parts.length === 2 && parts[0]?.type !== parts[1]?.type;
    raw += `Content-Type: multipart/${alternatives ? 'alternative' : 'mixed'}; boundary="${boundary}"\r\n\r\n`;
    for (const p of parts) raw += `--${boundary}\r\n${one(p)}`;
    raw += `--${boundary}--\r\n`;
  }
  return Buffer.from(raw, 'latin1');
}
