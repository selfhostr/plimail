import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createJmapApiKey,
  jmapLab,
  jmapLabCall,
  jmapLabEnabled,
  jmapLabMailboxes,
  jmapLabUrl,
  resetJmapUser,
  seedJmap,
} from '../src/index.ts';

// Stalwart's JMAP from lab/compat/compose.yml: runs only with PLIMAIL_LAB_JMAP_URL set (the main lab has no JMAP).
const USER = 'j2';
const raw = (subject: string) =>
  `From: a@lab.test\r\nTo: j2@lab.test\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@lab.test>\r\nDate: Sat, 12 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!jmapLabEnabled())('stalwart jmap', () => {
  beforeAll(() => resetJmapUser(USER));
  afterAll(() => resetJmapUser(USER));

  it('seeds with Email/import, in the inbox or a folder made on demand, and resets to empty', async () => {
    const ids = await seedJmap(USER, [
      { raw: raw('one'), keywords: ['$seen'] },
      { raw: raw('two'), mailbox: 'Lab/Seeded' },
    ]);
    expect(ids).toHaveLength(2);
    const [got] = await jmapLabCall(USER, (accountId) => [
      ['Email/get', { accountId, ids, properties: ['subject', 'keywords', 'mailboxIds'] }, 'g'],
    ]);
    const list = got?.list as Array<{ subject: string; keywords: Record<string, boolean> }>;
    expect(list.map((e) => e.subject)).toEqual(['one', 'two']);
    // Stalwart adds keywords of its own ($hasnoattachment)
    expect(list[0]?.keywords).toMatchObject({ $seen: true });
    expect((await jmapLabMailboxes(USER)).some((b) => b.name === 'Lab/Seeded')).toBe(true);

    await resetJmapUser(USER);
    const [query] = await jmapLabCall(USER, (accountId) => [['Email/query', { accountId }, 'q']]);
    expect(query?.ids).toEqual([]);
    expect((await jmapLabMailboxes(USER)).every((b) => b.role)).toBe(true);
  });

  it('makes API keys that authenticate as Bearer', async () => {
    const key = await createJmapApiKey(USER);
    const res = await fetch(`${jmapLab.origin}/jmap/session`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(res.status).toBe(200);
    const session = (await res.json()) as { apiUrl: string };
    expect(jmapLabUrl(session.apiUrl).origin).toBe(jmapLab.origin);
  });
});
