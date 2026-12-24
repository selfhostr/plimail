import { createServer, type Server, type Socket } from 'node:net';

// A scripted SMTP server on 127.0.0.1 for tests: plain text, no AUTH, one reply per command. What it does
// once the body ended (the lone "." line) is the test's choice: accept, refuse with a code, drop the
// connection, or never answer.

export type AfterData = { reply: number; afterMs?: number } | { drop: true } | { hang: true };

export type SmtpMock = {
  port: number;
  /** Bodies received up to their final dot, accepted or not. */
  readonly bodies: number;
  /** Bodies the server accepted (250 after the dot). */
  readonly accepted: number;
  /** What the next sessions do after the dot: one entry per session, the last one repeats. */
  script(steps: AfterData[]): void;
  close(): Promise<void>;
};

export async function startSmtpMock(steps: AfterData[] = [{ reply: 250 }]): Promise<SmtpMock> {
  let plan = [...steps];
  let bodies = 0;
  let accepted = 0;
  const sockets = new Set<Socket>();

  const next = (): AfterData => (plan.length > 1 ? (plan.shift() as AfterData) : (plan[0] ?? { reply: 250 }));

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const step = next();
    let buffer = '';
    let inData = false;
    const say = (line: string) => {
      if (!socket.destroyed) socket.write(`${line}\r\n`);
    };
    say('220 mock ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          buffer = buffer.slice(end + 5);
          inData = false;
          bodies++;
          if ('drop' in step) {
            socket.destroy();
            return;
          }
          if ('hang' in step) continue;
          if (step.reply === 250) accepted++;
          const last = step.reply === 250 ? '250 2.0.0 queued' : `${step.reply} mock refusal`;
          if (step.afterMs) setTimeout(() => say(last), step.afterMs);
          else say(last);
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const verb = line.split(/[\s:]/)[0]?.toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') say('250 mock');
        else if (verb === 'MAIL' || verb === 'RCPT' || verb === 'RSET' || verb === 'NOOP') say('250 ok');
        else if (verb === 'DATA') {
          inData = true;
          // The end mark is "\r\n.\r\n": the CRLF before the dot may be the one that ended DATA.
          buffer = `\r\n${buffer}`;
          say('354 go ahead');
        } else if (verb === 'QUIT') {
          say('221 bye');
          socket.end();
          return;
        } else say('502 not implemented');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('smtp mock: no port');

  return {
    port: address.port,
    get bodies() {
      return bodies;
    },
    get accepted() {
      return accepted;
    },
    script(s) {
      plan = [...s];
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
