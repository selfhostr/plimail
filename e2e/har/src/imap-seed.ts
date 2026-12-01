import net from 'node:net';

/**
 * Minimal IMAP client: logs in and APPENDs messages to a mailbox. It only talks to the lab Dovecot
 * (plain text, throwaway data); it exists so the package needs no IMAP dependency.
 */
export async function appendMessages(opts: {
  host: string;
  port: number;
  user: string;
  password: string;
  mailbox?: string;
  messages: string[];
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
  const command = async (line: string, literal?: string): Promise<void> => {
    const t = `A${++tag}`;
    socket.write(`${t} ${line}\r\n`);
    if (literal !== undefined) {
      await until(() => buffer.match(/^\+ /m));
      buffer = '';
      socket.write(`${literal}\r\n`);
    }
    const m = await until(() => buffer.match(new RegExp(`^${t} (OK|NO|BAD)(.*)$`, 'm')));
    buffer = '';
    if (m[1] !== 'OK') throw new Error(`IMAP ${line.split(' ')[0]} failed: ${m[0]}`);
  };

  try {
    await until(() => buffer.match(/^\* OK/m));
    buffer = '';
    await command(`LOGIN "${opts.user}" "${opts.password}"`);
    for (const raw of opts.messages) {
      const body = raw.replace(/\r?\n/g, '\r\n');
      await command(`APPEND "${mailbox}" {${Buffer.byteLength(body)}}`, body);
    }
    await command('LOGOUT');
  } finally {
    socket.destroy();
  }
}
