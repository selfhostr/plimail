import { connect, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadBody } from '../src/body/download.ts';
import { snippetFromBody } from '../src/body/snippet.ts';
import type { StructNode } from '../src/body/structure.ts';
import { readSnippet } from '../src/readmodel/snippets.ts';

// The list preview and the reader through the real imapflow (transfer decoding, iconv-lite) on Dovecot:
// both must read an Outlook-style iso-8859-1 0x92 as a right single quote.
const lease = labUser('snipcs');
const USER = lease.user;
let n = 0;
const message = (headers: string, body: string | Buffer) =>
  Buffer.concat([
    Buffer.from(
      `Message-ID: <snipcs.${Date.now()}.${n++}@lab.test>\r\nFrom: a@lab.test\r\nTo: b@lab.test\r\nSubject: cs\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\n${headers}\r\n`,
      'latin1',
    ),
    typeof body === 'string' ? Buffer.from(body, 'latin1') : body,
    Buffer.from('\r\n'),
  ]);

describe('snippet and reader charset on Dovecot', () => {
  let other: OtherClient;

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
  });
  afterAll(async () => {
    await other.close();
    await lease.dispose();
  });

  const read = async (raw: Buffer, maxBytes?: number) => {
    const uid = await other.add('INBOX', raw);
    // a fresh session per message: one opened before the APPEND may not see it yet
    const client = await connect({ user: USER });
    const lock = await client.getMailboxLock('INBOX');
    try {
      const msg = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
      const structure = (msg ? msg.bodyStructure : undefined) as unknown as StructNode;
      const snippet = await readSnippet(client, uid, structure, maxBytes);
      const body = await downloadBody(client, uid);
      return { snippet, reader: snippetFromBody(body?.text ?? null, body?.html ?? null) };
    } finally {
      lock.release();
      await client.logout().catch(() => {});
    }
  };

  it.each([
    ['iso-8859-1, quoted-printable =92', 'iso-8859-1', 'quoted-printable', 'J=92ai re=E7u ta =93note=94'],
    ['iso-8859-1, 8bit 0x92', 'iso-8859-1', '8bit', 'J\x92ai re\xe7u ta \x93note\x94'],
    ['windows-1252, 8bit 0x92', 'windows-1252', '8bit', 'J\x92ai re\xe7u ta \x93note\x94'],
    ['utf-8, base64', 'utf-8', 'base64', Buffer.from('J’ai reçu ta “note”', 'utf8').toString('base64')],
  ])('%s', async (_name, charset, cte, body) => {
    const r = await read(
      message(
        `Content-Type: text/plain; charset="${charset}"\r\nContent-Transfer-Encoding: ${cte}\r\n`,
        body,
      ),
    );
    expect(r.snippet).toBe('J’ai reçu ta “note”');
    expect(r.reader).toBe(r.snippet);
  });

  it('never ends in U+FFFD when the size limit cuts a UTF-8 character', async () => {
    const text = Buffer.from('ok ’’’', 'utf8');
    const raw = message(
      'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n',
      text.toString('base64'),
    );
    for (const max of [4, 5, 7, 8, 10]) {
      const r = await read(raw, max);
      expect(r.snippet, `maxBytes ${max}`).not.toContain('�');
      expect(r.snippet).toMatch(/^ok( ’+)?$/);
    }
  });
});
