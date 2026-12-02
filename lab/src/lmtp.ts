import { createConnection } from 'node:net';
import { lab } from './constants.ts';

/**
 * Delivers `raw` (CRLF line ends) to `user` over LMTP, as an MTA would: Dovecot runs the user's
 * active Sieve script on it. Resolves with the server's reply to DATA for that recipient.
 */
export async function deliver(
  user: string,
  raw: string,
  opts: { port?: number; from?: string } = {},
): Promise<string> {
  const socket = createConnection({ host: lab.host, port: opts.port ?? lab.lmtp.port });
  socket.setEncoding('utf8');
  let buffer = '';
  const waiters: Array<(line: string) => void> = [];
  // one complete reply per waiter: the last line of a reply has a space after the code
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const m = /^(\d{3}) [^\r\n]*\r\n/m.exec(buffer);
      if (!m) break;
      const reply = buffer.slice(0, m.index + m[0].length);
      buffer = buffer.slice(reply.length);
      waiters.shift()?.(reply.trim());
    }
  });
  const failed = new Promise<never>((_, reject) => {
    socket.on('error', reject);
    socket.setTimeout(10_000, () => reject(new Error('LMTP timeout')));
  });
  const reply = () => Promise.race([new Promise<string>((r) => waiters.push(r)), failed]);
  const send = async (line: string, expect: string) => {
    const r = reply();
    socket.write(`${line}\r\n`);
    const answer = await r;
    if (!answer.split('\r\n').at(-1)?.startsWith(expect)) throw new Error(`LMTP ${line}: ${answer}`);
    return answer;
  };
  try {
    const greeting = await reply();
    if (!greeting.startsWith('220')) throw new Error(`LMTP greeting: ${greeting}`);
    await send('LHLO lab.test', '250');
    await send(`MAIL FROM:<${opts.from ?? 'sender@ext.test'}>`, '250');
    await send(`RCPT TO:<${user}@lab.test>`, '250');
    await send('DATA', '354');
    const body = raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    return await send(`${body}${body.endsWith('\r\n') ? '' : '\r\n'}.`, '250');
  } finally {
    socket.end('QUIT\r\n');
  }
}
