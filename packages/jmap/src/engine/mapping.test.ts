import { describe, expect, it } from 'vitest';
import { bodyOfRaw, decodeTransfer } from './body.ts';
import { keywordsToFlags, mailboxFolders, rowFromEmail, specialUseOf } from './mapping.ts';

describe('keywordsToFlags', () => {
  it('maps the system keywords, lowercases the others and never keeps the server ones', () => {
    expect(
      keywordsToFlags({
        $seen: true,
        $Flagged: true,
        $answered: true,
        $draft: true,
        Work: true,
        $hasnoattachment: true,
        $HasAttachment: true,
        $canunsubscribe: true,
        $ismailinglist: true,
        $off: false,
      }),
    ).toEqual(['\\Answered', '\\Draft', '\\Flagged', '\\Seen', 'work']);
    expect(keywordsToFlags(null)).toEqual([]);
  });
});

describe('mailboxFolders', () => {
  it('makes the inbox INBOX, joins children with /, and keeps colliding paths apart', () => {
    const folders = mailboxFolders([
      { id: 'b', name: 'Sub', parentId: 'a', role: null },
      { id: 'a', name: 'Work', parentId: null, role: null },
      { id: 'i', name: 'Inbox', parentId: null, role: 'inbox' },
      { id: 'x', name: 'INBOX', parentId: null, role: null },
      { id: 't', name: 'Trash', parentId: null, role: 'trash' },
      { id: 'c', name: 'Work/Sub', parentId: null, role: null },
      { id: 'loop1', name: 'L1', parentId: 'loop2', role: null },
      { id: 'loop2', name: 'L2', parentId: 'loop1', role: null },
    ] as never);
    const byId = Object.fromEntries(folders.map((f) => [f.mailboxId, f.path]));
    expect(byId.i).toBe('INBOX');
    expect(byId.x).toBe('INBOX [x]');
    expect(byId.b).toBe('Work/Sub');
    expect(byId.c).toBe('Work/Sub [c]');
    expect(new Set(folders.map((f) => f.path)).size).toBe(folders.length);
    expect(folders.find((f) => f.mailboxId === 't')?.specialUse).toBe('\\Trash');
    expect(specialUseOf('inbox')).toBeNull();
  });
});

describe('rowFromEmail', () => {
  it('reads the headers JMAP gives raw, in their own charset', () => {
    const row = rowFromEmail(
      {
        id: 'E1',
        mailboxIds: { i: true },
        keywords: { $seen: true },
        size: 100,
        receivedAt: '2026-12-01T10:00:00Z',
        headers: [
          { name: 'Message-ID', value: ' <a@x>' },
          { name: 'From', value: ' =?ISO-8859-1?Q?Ren=E9?= <rene@x.example>' },
          { name: 'Subject', value: ' =?UTF-8?B?Q2Fmw6k=?=' },
        ],
      },
      7,
    );
    expect(row).toMatchObject({
      uid: 7,
      messageId: '<a@x>',
      subject: 'Café',
      fromName: 'René',
      isRead: true,
    });
  });
});

describe('bodyOfRaw', () => {
  it('gives the encoded size of an attachment, as IMAP does, and decodes its bytes', async () => {
    const pdf = Buffer.from('%PDF-1.4 x').toString('base64');
    const raw = new TextEncoder().encode(
      [
        'Content-Type: multipart/mixed; boundary="b"',
        '',
        '--b',
        'Content-Type: text/plain',
        '',
        'Hi',
        '--b',
        'Content-Type: application/pdf; name="a.pdf"',
        'Content-Disposition: attachment; filename="a.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        pdf,
        '--b--',
        '',
      ].join('\r\n'),
    );
    const body = await bodyOfRaw(raw);
    expect(body.attachments).toEqual([
      expect.objectContaining({ part: '2', size: pdf.length, encoding: 'base64' }),
    ]);
    expect(Buffer.from(decodeTransfer(new TextEncoder().encode(pdf), 'base64')).toString()).toBe(
      '%PDF-1.4 x',
    );
  });
});

describe('a mailbox tree no honest server lists', () => {
  it('refuses a chain whose paths would fill the memory, too many mailboxes, and a cycle stays harmless', () => {
    const chain = Array.from({ length: 5_000 }, (_, i) => ({
      id: `m${i}`,
      name: 'x'.repeat(1_000),
      parentId: i > 0 ? `m${i - 1}` : null,
    }));
    expect(() => mailboxFolders(chain)).toThrow(/too long|too deep/);
    expect(() => mailboxFolders([...chain].reverse())).toThrow(/too long|too deep/);
    expect(() =>
      mailboxFolders(Array.from({ length: 10_001 }, (_, i) => ({ id: `m${i}`, name: `m${i}` }))),
    ).toThrow(/more than 10000/);
    const nested = Array.from({ length: 50 }, (_, i) => ({
      id: `m${i}`,
      name: `Folder ${i}`,
      parentId: i > 0 ? `m${i - 1}` : null,
    }));
    expect(mailboxFolders(nested).at(-1)?.path.split('/')).toHaveLength(50);
  });
});
