import { connect, labUser } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSearchQuery, searchFolderOnServer, serverSearchCriteria } from '../src/index.ts';

// The IMAP SEARCH fallback against Dovecot: what the user types reaches the server as values only.
const lease = labUser('search');

const mail = (subject: string, body: string) =>
  Buffer.from(
    `From: Alice <alice@lab.test>\r\nTo: Bob <bob@corp.lab.test>\r\nSubject: ${subject}\r\n` +
      'Date: Tue, 01 Dec 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\n' +
      `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body}\r\n`,
  );

describe('IMAP SEARCH fallback on Dovecot', () => {
  let client: ImapFlow;
  const uids: Record<string, number> = {};
  const find = async (q: string) => {
    const criteria = serverSearchCriteria(parseSearchQuery(q));
    if (!criteria) throw new Error(`no criteria for ${q}`);
    const found = await searchFolderOnServer(client, 'INBOX', criteria);
    const names = Object.entries(uids);
    return found.map((u) => names.find(([, v]) => v === u)?.[0] ?? u).sort();
  };

  beforeAll(async () => {
    client = await connect({ user: lease.user });
    const add = async (key: string, subject: string, body: string) => {
      const res = await client.append('INBOX', mail(subject, body));
      const uid = res === false ? undefined : res.uid;
      if (!uid) throw new Error('APPEND gave no UID');
      uids[key] = uid;
    };
    await add('quote', 'say quote"d and C:\\temp', 'nothing special');
    await add('accents', 'Réunion', 'la classe des élèves');
    await add('zh', 'cn', '今天的天气很好');
    await add('budget', 'Budget 2027', 'draft numbers');
    await add('budget-final', 'Budget 2027', 'final numbers');
  });

  afterAll(async () => {
    await client?.logout().catch(() => {});
    await lease.dispose();
  });

  it('finds bodies Postgres may not hold, with the operators', async () => {
    expect(await find('numbers')).toEqual(['budget', 'budget-final']);
    expect(await find('budget -draft')).toEqual(['budget-final']);
    expect(await find('from:alice to:corp.lab.test final')).toEqual(['budget-final']);
    expect(await find('élèves')).toEqual(['accents']);
    expect(await find('天气')).toEqual(['zh']);
  });

  it('sends quotes, backslashes and line breaks as data, and the session stays usable', async () => {
    expect(await find('quote"d')).toEqual(['quote']);
    expect(await find('"C:\\temp"')).toEqual(['quote']);
    expect(await find('subject:"x\r\nA1 LOGOUT"')).toEqual([]);
    expect(await find('zzq" OR ALL "zzq')).toEqual([]);
    expect(await find('{5}')).toEqual([]);
    expect(client.usable).toBe(true);
    expect(await find('numbers')).toHaveLength(2);
  });
});
