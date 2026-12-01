import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { appendMessages } from './imap-seed.ts';
import { imapDate } from './lab.ts';

/** A scripted IMAP server: answers each command from `mailboxes` (name -> message count) and logs it. */
function fakeImap(mailboxes: Record<string, number>) {
  const log: string[] = [];
  const server = net.createServer((socket) => {
    let pending = '';
    let literal = 0;
    socket.write('* OK fake ready\r\n');
    socket.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      for (;;) {
        if (literal > 0) {
          if (Buffer.byteLength(pending) < literal + 2) return;
          pending = pending.slice(literal + 2);
          literal = 0;
          socket.write(`${log.at(-1)?.split(' ')[0]} OK APPEND done\r\n`);
          continue;
        }
        const end = pending.indexOf('\r\n');
        if (end < 0) return;
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const [tag = '', cmd, arg] = line.split(' ');
        log.push(`${tag} ${line.slice(tag.length + 1)}`);
        const name = arg?.replace(/"/g, '');
        if (cmd === 'SELECT' && name !== undefined && !(name in mailboxes))
          socket.write(`${tag} NO no such mailbox\r\n`);
        else if (cmd === 'SEARCH') {
          const n = mailboxes[current] ?? 0;
          socket.write(
            `* SEARCH${Array.from({ length: n }, (_, i) => ` ${i + 1}`).join('')}\r\n${tag} OK\r\n`,
          );
        } else if (cmd === 'APPEND') {
          literal = Number(/\{(\d+)\}$/.exec(line)?.[1]);
          socket.write('+ go ahead\r\n');
        } else {
          if (cmd === 'SELECT' && name !== undefined) current = name;
          socket.write(`${tag} OK\r\n`);
        }
      }
    });
  });
  let current = '';
  return { server, log: () => log.map((l) => l.replace(/^A\d+ /, '')) };
}

let close: (() => void) | undefined;
afterEach(() => close?.());

async function run(mailboxes: Record<string, number>, empty: string[]) {
  const fake = fakeImap(mailboxes);
  await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', r));
  close = () => fake.server.close();
  const { port } = fake.server.address() as net.AddressInfo;
  await appendMessages({
    host: '127.0.0.1',
    port,
    user: 'u6',
    password: 'test',
    empty,
    messages: ['Subject: x\n\nbody\n'],
  });
  return fake.log();
}

describe('appendMessages', () => {
  it('empties the folders that exist and hold mail before appending', async () => {
    expect(await run({ INBOX: 3, Trash: 0 }, ['INBOX', 'Archive', 'Trash'])).toEqual([
      'LOGIN "u6" "test"',
      'SELECT "INBOX"',
      'SEARCH ALL',
      'STORE 1:* +FLAGS.SILENT (\\Deleted)',
      'EXPUNGE',
      'CLOSE',
      'SELECT "Archive"',
      'SELECT "Trash"',
      'SEARCH ALL',
      'CLOSE',
      'APPEND "INBOX" {20}',
      'LOGOUT',
    ]);
  });

  it('gives each message its INTERNALDATE when asked', async () => {
    const fake = fakeImap({});
    await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', r));
    close = () => fake.server.close();
    const { port } = fake.server.address() as net.AddressInfo;
    await appendMessages({
      host: '127.0.0.1',
      port,
      user: 'u6',
      password: 'test',
      messages: ['Subject: a\n\nbody\n', 'Subject: b\n\nbody\n'],
      internalDates: ['01-Dec-2026 10:00:00 +0000'],
    });
    expect(fake.log().filter((l) => l.startsWith('APPEND'))).toEqual([
      'APPEND "INBOX" "01-Dec-2026 10:00:00 +0000" {20}',
      'APPEND "INBOX" {20}',
    ]);
  });

  it('formats an IMAP date-time in UTC', () => {
    expect(imapDate(new Date('2026-12-01T09:05:07Z'))).toBe('01-Dec-2026 09:05:07 +0000');
  });

  it('touches no folder without `empty`', async () => {
    expect(await run({ INBOX: 3 }, [])).toEqual(['LOGIN "u6" "test"', 'APPEND "INBOX" {20}', 'LOGOUT']);
  });
});
