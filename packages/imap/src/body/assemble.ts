import { randomBytes } from 'node:crypto';
import type { BodyTree } from './structure.ts';

export interface DownloadedText {
  type: string;
  /** UTF-8: imapflow's `download` already undoes the transfer encoding AND converts the charset. */
  bytes: Uint8Array;
}

const wrap76 = (b64: string): string => b64.replace(/.{76}/g, '$&\r\n');

/**
 * Rebuilds a small MIME message from just the body parts that were downloaded, in the multiparts they sit in,
 * so `parseMessage` reads them as it would the whole message (versions of an alternative stay versions, not
 * bodies to join) without the attachments travelling. Null when none of them came.
 */
export function assembleBodyMessage(
  tree: BodyTree,
  texts: ReadonlyMap<string, DownloadedText>,
): Uint8Array | null {
  const id = randomBytes(12).toString('hex');
  let boundaries = 0;
  const write = (node: BodyTree): string | null => {
    if ('part' in node) {
      const p = texts.get(node.part);
      if (!p) return null;
      return `Content-Type: ${p.type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(Buffer.from(p.bytes).toString('base64'))}\r\n`;
    }
    const children = node.children.map(write).filter((c): c is string => c !== null);
    if (children.length === 0) return null;
    const boundary = `plimail-${id}-${boundaries++}`;
    let out = `Content-Type: multipart/${node.multipart}; boundary="${boundary}"\r\n\r\n`;
    for (const c of children) out += `--${boundary}\r\n${c}`;
    return `${out}--${boundary}--\r\n`;
  };
  const body = write(tree);
  return body === null ? null : Buffer.from(`MIME-Version: 1.0\r\n${body}`, 'latin1');
}
