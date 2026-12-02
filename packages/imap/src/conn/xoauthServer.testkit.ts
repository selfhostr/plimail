// Test support: a loopback IMAP server that speaks just enough to log in with AUTHENTICATE XOAUTH2, the
// way Gmail and Microsoft 365 answer it. It records every command so tests can prove a password never
// went out.
import { createServer, type Socket } from 'node:net';

export type XoauthServerOptions = {
  /** Tokens the server accepts; read at each AUTHENTICATE so a test can "refresh" between attempts. */
  validTokens: () => ReadonlySet<string>;
  /**
   * How a rejected token is answered. google: a `+` continuation carrying base64 JSON
   * `{"status":"401"}`, then a tagged `NO [AUTHENTICATIONFAILED]` once the client aborts the exchange.
   * microsoft: a tagged `NO AUTHENTICATE failed.` at once.
   */
  style: 'google' | 'microsoft';
  /** SASL mechanisms advertised. Defaults to XOAUTH2 and PLAIN, so a password fallback would show. */
  mechanisms?: string[];
};

export type XoauthServer = {
  port: number;
  /** Every command verb received, with the mechanism for AUTHENTICATE (`AUTHENTICATE XOAUTH2`). */
  commands: string[];
  /** Bearer tokens presented, in order. */
  tokens: string[];
  close(): Promise<void>;
};

export async function startXoauthServer(opts: XoauthServerOptions): Promise<XoauthServer> {
  const commands: string[] = [];
  const tokens: string[] = [];
  const sockets = new Set<Socket>();
  const mechs = (opts.mechanisms ?? ['XOAUTH2', 'PLAIN']).map((m) => `AUTH=${m}`).join(' ');
  const caps = `IMAP4rev1 SASL-IR ${mechs}`.trim();

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    const send = (line: string) => {
      if (!socket.destroyed) socket.write(`${line}\r\n`);
    };
    let pendingTag: string | null = null;
    let buffer = '';

    const handle = (line: string) => {
      if (pendingTag !== null) {
        // the client's answer to the error challenge (empty for XOAUTH2)
        send(`${pendingTag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)`);
        pendingTag = null;
        return;
      }
      const [tag = '*', verb = '', ...args] = line.split(' ');
      const cmd = verb.toUpperCase();
      if (cmd === 'AUTHENTICATE') {
        const mech = (args[0] ?? '').toUpperCase();
        commands.push(`AUTHENTICATE ${mech}`);
        if (mech !== 'XOAUTH2') return send(`${tag} NO [AUTHENTICATIONFAILED] not accepted here`);
        const payload = Buffer.from(args[1] ?? '', 'base64').toString();
        const field = payload.split('\u0001').find((f) => f.startsWith('auth=Bearer '));
        const token = field?.slice('auth=Bearer '.length) ?? '';
        tokens.push(token);
        if (opts.validTokens().has(token)) return send(`${tag} OK [CAPABILITY IMAP4rev1] Success`);
        if (opts.style === 'microsoft') return send(`${tag} NO AUTHENTICATE failed.`);
        const challenge = Buffer.from(
          JSON.stringify({ status: '401', schemes: 'Bearer', scope: 'https://mail.google.com/' }),
        ).toString('base64');
        pendingTag = tag;
        return send(`+ ${challenge}`);
      }
      commands.push(cmd);
      if (cmd === 'CAPABILITY') {
        send(`* CAPABILITY ${caps}`);
        return send(`${tag} OK CAPABILITY completed`);
      }
      if (cmd === 'LOGIN') return send(`${tag} NO [AUTHENTICATIONFAILED] not accepted here`);
      if (cmd === 'LOGOUT') {
        send('* BYE logging out');
        send(`${tag} OK LOGOUT completed`);
        socket.end();
        return;
      }
      send(`${tag} OK ${cmd} completed`);
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (let i = buffer.indexOf('\r\n'); i >= 0; i = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        handle(line);
      }
    });
    send(`* OK [CAPABILITY ${caps}] fake XOAUTH2 server ready`);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    commands,
    tokens,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
