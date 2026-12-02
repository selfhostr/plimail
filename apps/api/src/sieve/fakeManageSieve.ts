// A ManageSieve server on 127.0.0.1 for the route tests: plain text (no STARTTLS unless asked, and then it
// cannot really start TLS), SASL PLAIN, and the script commands on scripts kept in memory. It records every
// command, so a test can assert that nothing was written. Nothing here talks to a real server.
import { createServer, type Server, type Socket } from 'node:net';

export type FakeSieveOptions = {
  user?: string;
  pass?: string;
  extensions?: string[];
  /** Offer STARTTLS (the fake refuses the command itself); the client then never sends a password. */
  starttls?: boolean;
  sasl?: string[];
  /** The error text CHECKSCRIPT and PUTSCRIPT answer for an invalid script, or null. */
  invalid?: (content: string) => string | null;
  scripts?: Record<string, string>;
  active?: string | null;
};

export type FakeSieve = {
  port: number;
  scripts: Map<string, string>;
  active: string | null;
  /** Verbs received, in order, the password masked. */
  commands: string[];
  logins: Array<{ user: string; pass: string }>;
  connections: number;
  close(): Promise<void>;
};

type Token = string;

const quote = (s: string) => `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const literal = (s: string) => `{${Buffer.byteLength(s, 'utf8')}}\r\n${s}`;

/** Splits one complete command (literals inlined) into its strings and atoms. */
function tokenize(buf: Buffer): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < buf.length) {
    const ch = buf[i] as number;
    if (ch === 0x20 || ch === 0x0d || ch === 0x0a) {
      i++;
    } else if (ch === 0x22) {
      let s = '';
      i++;
      while (i < buf.length && buf[i] !== 0x22) {
        if (buf[i] === 0x5c) i++;
        s += String.fromCharCode(buf[i] as number);
        i++;
      }
      i++;
      out.push(Buffer.from(s, 'latin1').toString('utf8'));
    } else if (ch === 0x7b) {
      const close = buf.indexOf('}', i);
      const n = Number(
        buf
          .subarray(i + 1, close)
          .toString('latin1')
          .replace('+', ''),
      );
      const start = close + 3;
      out.push(buf.subarray(start, start + n).toString('utf8'));
      i = start + n;
    } else {
      let j = i;
      while (j < buf.length && buf[j] !== 0x20 && buf[j] !== 0x0d) j++;
      out.push(buf.subarray(i, j).toString('latin1'));
      i = j;
    }
  }
  return out;
}

/** The length of the first complete command in `buf` (CRLF included), or 0. */
function commandLength(buf: Buffer): number {
  let pos = 0;
  for (;;) {
    const nl = buf.indexOf('\r\n', pos);
    if (nl === -1) return 0;
    const m = /\{(\d+)\+?\}$/.exec(buf.subarray(pos, nl).toString('latin1'));
    if (!m) return nl + 2;
    pos = nl + 2 + Number(m[1]);
    if (pos > buf.length) return 0;
  }
}

export async function startFakeSieve(opts: FakeSieveOptions = {}): Promise<FakeSieve> {
  const user = opts.user ?? 'ann@example.org';
  const pass = opts.pass ?? 'secret';
  const extensions = opts.extensions ?? ['fileinto', 'imap4flags', 'vacation', 'date', 'relational'];
  const invalid =
    opts.invalid ?? ((s: string) => (s.includes('syntax-error') ? 'line 1: syntax error' : null));
  const sockets = new Set<Socket>();
  const fake: FakeSieve = {
    port: 0,
    scripts: new Map(Object.entries(opts.scripts ?? {})),
    active: opts.active ?? null,
    commands: [],
    logins: [],
    connections: 0,
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
  const caps = () =>
    `${[
      '"IMPLEMENTATION" "Fake Sieve"',
      `"SIEVE" ${quote(extensions.join(' '))}`,
      `"SASL" ${quote((opts.sasl ?? ['PLAIN']).join(' '))}`,
      ...(opts.starttls ? ['"STARTTLS"'] : []),
      '"VERSION" "1.0"',
      'OK "ready"',
    ].join('\r\n')}\r\n`;

  const answer = (tokens: Token[], authed: boolean): string => {
    const verb = (tokens[0] ?? '').toUpperCase();
    const arg = (n: number) => tokens[n] ?? '';
    fake.commands.push(verb === 'AUTHENTICATE' ? 'AUTHENTICATE ***' : verb);
    if (verb === 'CAPABILITY') return caps();
    if (verb === 'LOGOUT') return 'OK "bye"\r\n';
    if (verb === 'NOOP') return 'OK\r\n';
    if (verb === 'STARTTLS') return 'NO "not in this fake"\r\n';
    if (verb === 'AUTHENTICATE') {
      const [, u = '', p = ''] = Buffer.from(arg(2), 'base64').toString('utf8').split('\0');
      fake.logins.push({ user: u, pass: p });
      return u === user && p === pass ? 'OK "logged in"\r\n' : 'NO "Authentication failed"\r\n';
    }
    if (!authed) return 'NO "log in first"\r\n';
    switch (verb) {
      case 'LISTSCRIPTS':
        return `${[...fake.scripts.keys()].map((n) => `${quote(n)}${n === fake.active ? ' ACTIVE' : ''}\r\n`).join('')}OK\r\n`;
      case 'GETSCRIPT': {
        const s = fake.scripts.get(arg(1));
        return s === undefined
          ? 'NO (NONEXISTENT) "There is no script by that name"\r\n'
          : `${literal(s)}\r\nOK\r\n`;
      }
      case 'CHECKSCRIPT':
      case 'PUTSCRIPT': {
        const content = verb === 'PUTSCRIPT' ? arg(2) : arg(1);
        const error = invalid(content);
        if (error) return `NO ${quote(error)}\r\n`;
        if (verb === 'PUTSCRIPT') fake.scripts.set(arg(1), content);
        return 'OK\r\n';
      }
      case 'SETACTIVE': {
        const name = arg(1);
        if (name !== '' && !fake.scripts.has(name)) return 'NO (NONEXISTENT) "no such script"\r\n';
        fake.active = name === '' ? null : name;
        return 'OK\r\n';
      }
      case 'DELETESCRIPT':
        fake.scripts.delete(arg(1));
        return 'OK\r\n';
      default:
        return 'NO "unknown command"\r\n';
    }
  };

  const server: Server = createServer((socket) => {
    fake.connections++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buf = Buffer.alloc(0);
    let authed = false;
    socket.write(caps());
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const n = commandLength(buf);
        if (!n) return;
        const tokens = tokenize(buf.subarray(0, n));
        buf = buf.subarray(n);
        const reply = answer(tokens, authed);
        if ((tokens[0] ?? '').toUpperCase() === 'AUTHENTICATE' && reply.startsWith('OK')) authed = true;
        socket.write(reply);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  fake.port = typeof address === 'object' && address ? address.port : 0;
  return fake;
}
