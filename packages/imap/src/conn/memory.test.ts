// What an IMAP server can make the process hold, over a real socket with the real imapflow.
import { createServer, type Server, type Socket } from 'node:net';
import { SharedBudget } from '@plimail/core';
import { ImapFlow } from 'imapflow';
import { afterEach, describe, expect, it } from 'vitest';
import { IMAP_RESPONSE_LIMITS } from './connect.ts';
import { limitMemory, rowCost } from './memory.ts';
import { PROBE_RESPONSE_LIMITS, probeImapLogin } from './probe.ts';

const MB = 1024 * 1024;

let server: Server | null = null;
let client: ImapFlow | null = null;
afterEach(() => {
  client?.close();
  server?.close();
  server = null;
  client = null;
});

/** Logs anybody in and opens any mailbox; a FETCH is answered by `fetch`, which writes and ends with `done`. */
async function imapServer(
  fetch: (write: (data: string | Buffer) => Promise<void>, socket: Socket) => Promise<void>,
  exists = 1,
): Promise<number> {
  server = createServer((socket) => {
    socket.on('error', () => {});
    const write = (data: string | Buffer) =>
      new Promise<void>((resolve) => {
        if (socket.destroyed) return resolve();
        if (socket.write(data)) return resolve();
        const done = () => {
          socket.off('drain', done);
          socket.off('close', done);
          resolve();
        };
        socket.on('drain', done);
        socket.on('close', done);
      });
    void write('* OK ready\r\n');
    let buffer = '';
    socket.on('data', async (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        const at = buffer.indexOf('\r\n');
        if (at < 0) return;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const [tag = '', verb = '', sub = ''] = line.split(' ');
        const command = verb === 'UID' ? sub : verb;
        if (command === 'CAPABILITY') await write('* CAPABILITY IMAP4rev1\r\n');
        if (command === 'LIST' || command === 'LSUB') await write('* LIST () "/" INBOX\r\n');
        if (command === 'SELECT' || command === 'EXAMINE')
          await write(`* ${exists} EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n* OK [UIDNEXT ${exists + 1}] ok\r\n`);
        if (command === 'FETCH') await fetch(write, socket);
        await write(`${tag} OK done\r\n`);
      }
    });
  });
  await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
  const address = server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

async function open(port: number, budget: SharedBudget, owner = 'u'): Promise<ImapFlow> {
  client = new ImapFlow({
    host: '127.0.0.1',
    port,
    secure: false,
    auth: { user: 'u', pass: 'p' },
    logger: false,
    disableAutoIdle: true,
    ...IMAP_RESPONSE_LIMITS,
  });
  client.on('error', () => {});
  limitMemory(client, owner, budget);
  await client.connect();
  await client.mailboxOpen('INBOX');
  return client;
}

const budget = (perOwner: number) => new SharedBudget({ what: 'test', perOwner, total: 3 * perOwner });
const literal = (seq: number, bytes: number) =>
  Buffer.concat([
    Buffer.from(`* ${seq} FETCH (UID ${seq} BODY[HEADER] {${bytes}}\r\n`),
    Buffer.alloc(bytes, 'a'),
    Buffer.from(')\r\n'),
  ]);

describe('memory of one user', () => {
  it('ends a command whose answers, each allowed alone, are too much together', async () => {
    let sent = 0;
    const port = await imapServer(async (write, socket) => {
      for (let i = 1; i <= 100 && !socket.destroyed; i++) {
        await write(literal(i, MB));
        sent++;
      }
    });
    const b = budget(8 * MB);
    const c = await open(port, b);
    await expect(c.fetchAll('1:100', { uid: true, headers: true }, { uid: true })).rejects.toThrow(
      /more than one user may hold/,
    );
    expect(c.usable).toBe(false);
    expect(sent).toBeLessThan(60);
    await new Promise((r) => setTimeout(r, 20));
    expect(b.heldBy()).toBe(0);
  });

  it('counts small rows that nobody asked for by what they cost once parsed', async () => {
    const port = await imapServer(async (write, socket) => {
      const flags = Array.from({ length: 200 }, (_, i) => `f${i}`).join(' ');
      const lines = Array.from(
        { length: 100 },
        (_, i) => `* ${i + 1} FETCH (UID ${i + 1} FLAGS (${flags}))\r\n`,
      );
      for (let i = 0; i < 1_000 && !socket.destroyed; i++) await write(lines.join(''));
    });
    const b = budget(8 * MB);
    const c = await open(port, b);
    await expect(c.fetchAll('1:2', { uid: true, flags: true }, { uid: true })).rejects.toThrow(
      /more than one user may hold/,
    );
    expect(c.usable).toBe(false);
  });

  it('gives each command its own count: many of them pass on one session', async () => {
    const port = await imapServer(async (write) => {
      await write(literal(1, 3 * MB));
    });
    const b = budget(8 * MB);
    const c = await open(port, b);
    for (let i = 0; i < 6; i++) {
      const rows = await c.fetchAll('1', { uid: true, headers: true }, { uid: true });
      expect(rows[0]?.headers?.length).toBe(3 * MB);
    }
    expect(b.heldBy()).toBeLessThan(MB);
  });
});

describe('an honest server, with the limits of production', () => {
  const production = () => new SharedBudget({ what: 'test', perOwner: 256 * MB, total: 768 * MB });

  it('reads the flags of a folder of 200,000 mails in one command', async () => {
    const n = 200_000;
    const port = await imapServer(async (write) => {
      for (let i = 0; i < n; i += 1_000) {
        let out = '';
        for (let j = i + 1; j <= i + 1_000; j++)
          out += `* ${j} FETCH (UID ${j} FLAGS (\\Seen \\Answered))\r\n`;
        await write(out);
      }
    }, n);
    const b = production();
    const c = await open(port, b);
    const rows = await c.fetchAll('1:*', { uid: true, flags: true }, { uid: true });
    expect(rows).toHaveLength(n);
    // a mailbox of three times as many would pass too
    expect(rows.reduce((sum, r) => sum + rowCost(r), 0)).toBeLessThan(64 * MB);
  }, 60_000);

  it('reads a mail of 150 MB on the smallest machine, when nothing else is being read', async () => {
    const port = await imapServer(async (write) => {
      await write(literal(1, 150 * MB));
    });
    const small = new SharedBudget({ what: 'test', perOwner: 64 * MB, total: 128 * MB, alone: 160 * MB });
    const c = await open(port, small);
    const rows = await c.fetchAll('1', { uid: true, headers: true }, { uid: true });
    expect(rows[0]?.headers?.length).toBe(150 * MB);
  }, 60_000);

  it('reads a mail with 50 MB attached, and one of 150 MB', async () => {
    let size = 70 * MB;
    const port = await imapServer(async (write) => {
      await write(Buffer.from(`* 1 FETCH (UID 1 BODY[] {${size}}\r\n`));
      const piece = Buffer.alloc(MB, 'a');
      for (let i = 0; i < size; i += MB) await write(piece);
      await write(')\r\n');
    });
    const c = await open(port, production());
    for (size of [70 * MB, 150 * MB]) {
      const msg = await c.fetchOne('1', { source: true }, { uid: true });
      expect(msg && msg.source?.length).toBe(size);
    }
  }, 60_000);
});

describe('the connection test', () => {
  it('keeps the limits of a login whatever its caller passes', async () => {
    let seen: Record<string, unknown> = {};
    const r = await probeImapLogin(
      { host: 'x', port: 993, auth: { user: 'u' }, maxLiteralSize: 1e9 },
      1_000,
      (o) => {
        seen = o as unknown as Record<string, unknown>;
        return { connect: async () => {}, logout: async () => {}, on: () => undefined } as never;
      },
    );
    expect(r.ok).toBe(true);
    expect(seen).toMatchObject(PROBE_RESPONSE_LIMITS);
  });
});
