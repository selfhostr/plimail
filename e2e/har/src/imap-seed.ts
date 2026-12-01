import net from 'node:net';

/**
 * Minimal IMAP client: logs in, empties the folders of `empty` (those that exist), then APPENDs messages
 * to a mailbox. It only talks to the lab Dovecot (plain text, throwaway data); it exists so the package
 * needs no IMAP dependency.
 */
export async function appendMessages(opts: {
  host: string;
  port: number;
  user: string;
  password: string;
  mailbox?: string;
  /** Folders whose messages are all deleted first; a folder that does not exist is skipped. */
  empty?: string[];
  messages: string[];
  /**
   * The INTERNALDATE of each message, by index (`01-Dec-2026 10:00:00 +0000`); the server's clock when
   * absent. Both backends sort by it, so messages appended in the same second have no stable order.
   */
  internalDates?: string[];
}): Promise<void> {
  const mailbox = opts.mailbox ?? 'INBOX';
  const socket = net.connect(opts.port, opts.host);
  let buffer = '';
  let waiter: (() => void) | undefined;
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    waiter?.();
  });
  const failed = new Promise<never>((_, reject) => socket.on('error', reject));

  const until = async (test: () => RegExpMatchArray | null): Promise<RegExpMatchArray> => {
    for (;;) {
      const m = test();
      if (m) return m;
      await Promise.race([new Promise<void>((r) => (waiter = r)), failed]);
    }
  };
  let tag = 0;
  const command = async (line: string, literal?: string, allowNo = false): Promise<string> => {
    const t = `A${++tag}`;
    socket.write(`${t} ${line}\r\n`);
    if (literal !== undefined) {
      await until(() => buffer.match(/^\+ /m));
      buffer = '';
      socket.write(`${literal}\r\n`);
    }
    const m = await until(() => buffer.match(new RegExp(`^${t} (OK|NO|BAD)(.*)$`, 'm')));
    const text = buffer;
    buffer = '';
    if (m[1] === 'OK') return text;
    if (m[1] === 'NO' && allowNo) return '';
    throw new Error(`IMAP ${line.split(' ')[0]} failed: ${m[0]}`);
  };

  try {
    await until(() => buffer.match(/^\* OK/m));
    buffer = '';
    await command(`LOGIN "${opts.user}" "${opts.password}"`);
    for (const folder of opts.empty ?? []) {
      // NO: the folder does not exist. SEARCH first: STORE 1:* is an error on an empty folder.
      if (!(await command(`SELECT "${folder}"`, undefined, true))) continue;
      const found = /^\* SEARCH([\d ]*)\r?$/m.exec(await command('SEARCH ALL'))?.[1]?.trim();
      if (found) {
        await command('STORE 1:* +FLAGS.SILENT (\\Deleted)');
        await command('EXPUNGE');
      }
      await command('CLOSE');
    }
    for (const [i, raw] of opts.messages.entries()) {
      const body = raw.replace(/\r?\n/g, '\r\n');
      const date = opts.internalDates?.[i];
      await command(`APPEND "${mailbox}"${date ? ` "${date}"` : ''} {${Buffer.byteLength(body)}}`, body);
    }
    await command('LOGOUT');
  } finally {
    socket.destroy();
  }
}
