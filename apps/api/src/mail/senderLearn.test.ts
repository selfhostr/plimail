// The name of an account's receiving server is what most of its last INBOX mails show (specs/api/mail-sender-verified.md),
// and a verdict made with another name or another rule is made again.
import {
  backfillSenders,
  hasSenderBacklog,
  type MessageRow,
  majorityHost,
  SENDER_RULE,
  upsertMessages,
} from '@plimail/imap';
import { evidenceOf, parseHeadersOnly } from '@plimail/mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';

const A = 'mx.a.example';
const B = 'mx.b.example';
const AR = (host: string) => `Authentication-Results: ${host}; dmarc=pass header.from=sender.com`;

describe('majorityHost', () => {
  it('needs three votes and more than half of them', () => {
    expect(majorityHost([A, A])).toBeNull();
    expect(majorityHost([A, A, B])).toBe(A);
    expect(majorityHost([A, B, 'mx.c.example'])).toBeNull();
    expect(majorityHost([A, A, B, B])).toBeNull();
  });
  it('counts the hosts of one registrable domain as one name, the most frequent spelling winning', () => {
    expect(
      majorityHost(['mda-1.mail.infomaniak.ch', 'mda-2.mail.infomaniak.ch', 'mda-2.mail.infomaniak.ch', B]),
    ).toBe('mda-2.mail.infomaniak.ch');
  });
});

describe('the server name an account is judged against', () => {
  let t: TestDb;
  let accountId = '';
  let uid = 0;
  const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

  const rowOf = (host: string, days = 0): MessageRow => {
    uid++;
    const block = [
      AR(host),
      `Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by ${host} (Postfix) with ESMTPS id ${uid}`,
      'From: Anna <anna@sender.com>',
      'To: me@example.ch',
      'Subject: Plan',
      `Message-ID: <m${uid}@sender.com>`,
      '',
      '',
    ].join('\r\n');
    const h = parseHeadersOnly(Buffer.from(block));
    return {
      uid,
      messageId: h.messageId,
      subject: h.subject,
      fromName: 'Anna',
      fromEmail: 'anna@sender.com',
      to: h.to,
      cc: h.cc,
      replyTo: [],
      inReplyTo: null,
      references: null,
      date: new Date(Date.now() - days * 86_400_000),
      flags: [],
      isRead: false,
      isStarred: false,
      hasAttachments: false,
      isBulk: false,
      listUnsubscribe: null,
      listUnsubscribePost: null,
      providerMsgid: null,
      senderName: null,
      senderEmail: null,
      deliveryAddresses: [],
      senderEvidence: evidenceOf(Buffer.from(block), h),
    };
  };
  const sync = async (hosts: string[], folder = 'INBOX', days = 0) => {
    for (const h of hosts) await upsertMessages(t.db, accountId, folder, [rowOf(h, days)]);
  };
  const trusted = async () =>
    (await q('SELECT trusted_authserv_id AS n FROM email_accounts WHERE id = $1', [accountId]))[0].n as
      | string
      | null;
  const verdicts = async () =>
    (
      await q('SELECT sender_verified AS v FROM messages WHERE account_id = $1 ORDER BY uid', [accountId])
    ).map((r) => r.v as boolean | null);

  beforeAll(async () => {
    t = await createTestDb();
    const u = (
      await q(
        `INSERT INTO users (username, password_hash) VALUES ('sl-' || gen_random_uuid(), 'x') RETURNING id`,
      )
    )[0].id;
    accountId = (
      await q(
        `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'm', 'me@example.ch') RETURNING id`,
        [u],
      )
    )[0].id;
  });
  beforeEach(async () => {
    await q('DELETE FROM messages');
    await q('DELETE FROM sender_server_votes');
    await q('DELETE FROM sender_account_state');
    await q('UPDATE email_accounts SET trusted_authserv_id = NULL');
    await q('INSERT INTO sender_account_state (account_id, rule) VALUES ($1, $2)', [accountId, SENDER_RULE]);
  });
  afterAll(async () => {
    await t.close();
  });

  it('one mail is not enough: unknown, never false', async () => {
    await sync([A]);
    expect(await trusted()).toBeNull();
    expect(await verdicts()).toEqual([null]);
  });

  it('three mails of one server are: the name is learnt and the next mail is judged against it', async () => {
    await sync([A, A, A, A]);
    expect(await trusted()).toBe(A);
    expect((await verdicts()).slice(-1)).toEqual([true]);
  });

  it('a minority host does not become the name, however early it came', async () => {
    await sync([B, A, A, A]);
    expect(await trusted()).toBe(A);
  });

  it('no majority: no name', async () => {
    await sync([A, B, 'mx.c.example']);
    expect(await trusted()).toBeNull();
    expect(await verdicts()).toEqual([null, null, null]);
  });

  it('only the INBOX votes: Sent, Drafts and imported folders do not', async () => {
    await sync([B, B, B, B, B], 'Sent');
    await sync([B, B], 'Archive/Imported');
    await sync([A]);
    expect(
      await q('SELECT count(*)::int AS n FROM sender_server_votes WHERE account_id = $1', [accountId]),
    ).toEqual([{ n: 1 }]);
    expect(await trusted()).toBeNull();
  });

  it('only the newest fifty mails vote: the name follows the majority, and the verdicts of the last days are made again', async () => {
    await sync([A, A, A, A], 'INBOX', 50);
    expect(await trusted()).toBe(A);
    await q('UPDATE messages SET sender_verified = false, date = now() WHERE account_id = $1', [accountId]);
    await sync(
      Array.from({ length: 50 }, () => B),
      'INBOX',
      0,
    );
    expect(await trusted()).toBe(B);
    // The mails of the old name went back to "not looked at" (the ones of the new name were judged as they came).
    const old = await q(
      `SELECT sender_verified AS v FROM messages WHERE account_id = $1 ORDER BY uid LIMIT 4`,
      [accountId],
    );
    expect(old.map((r) => r.v)).toEqual([null, null, null, null]);
    expect((await q('SELECT count(*)::int AS n FROM sender_server_votes'))[0].n).toBe(50);
  });

  it('another host of the same domain keeps the name and the verdicts', async () => {
    await sync([A, A, A, A]);
    const before = await verdicts();
    await sync([
      'mda-9.a.example',
      'mda-8.a.example',
      'mda-7.a.example',
      'mda-6.a.example',
      'mda-5.a.example',
    ]);
    expect(await trusted()).toBe(A);
    expect((await verdicts()).slice(0, before.length)).toEqual(before);
  });

  it('an account judged with an older rule forgets its name and its recent verdicts once', async () => {
    await sync([A, A, A, A]);
    await q('UPDATE messages SET sender_verified = false WHERE account_id = $1', [accountId]);
    await q('UPDATE sender_account_state SET rule = $1', [SENDER_RULE - 1]);
    await sync([A]);
    // The rule is current again, the name is learnt again from the votes, and the old verdicts were taken back.
    expect((await q('SELECT rule FROM sender_account_state'))[0].rule).toBe(SENDER_RULE);
    expect((await verdicts()).slice(0, 4)).toEqual([null, null, null, null]);
    await sync([A]);
    expect((await q('SELECT rule FROM sender_account_state'))[0].rule).toBe(SENDER_RULE);
  });

  it('a mail in Sent or Drafts is not judged, not counted and not left for the backfill', async () => {
    await q(
      `INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, 'Sent', 'Sent', '/', '\\Sent'), ($1, 'Drafts', 'Drafts', '/', '\\Drafts')`,
      [accountId],
    );
    for (let i = 0; i < 5; i++)
      await q(
        `INSERT INTO sender_server_votes (account_id, uid, host, received_at) VALUES ($1, $2, $3, now() - interval '2 days')`,
        [accountId, 70_000 + i, A],
      );
    await sync([A]);
    await sync([A], 'Sent');
    await sync([A], 'Drafts');
    expect(await verdicts()).toEqual([true, null, null]);
    expect(await hasSenderBacklog(t.db, accountId)).toBe(false);
  });

  it('a host the server names itself by (seen at least three times) is the server for the first Received line', async () => {
    await sync([A, A, A, A, A, A, A, A]);
    const other = 'mx.alias.example';
    await q(
      `INSERT INTO sender_server_votes (account_id, uid, host, received_at) VALUES ($1, 80001, $2, now()), ($1, 80002, $2, now()), ($1, 80003, $2, now())`,
      [accountId, other],
    );
    await sync([other]);
    expect((await verdicts()).slice(-1)).toEqual([true]);
    // A host seen twice, or never, is not.
    await q(`DELETE FROM sender_server_votes WHERE uid = 80003`);
    await sync(['mx.never.example']);
    expect((await verdicts()).slice(-1)).toEqual([false]);
  });

  it('an account never looked at with this rule has a backlog even with no unjudged mail, and not after', async () => {
    await q('DELETE FROM sender_account_state');
    expect(await hasSenderBacklog(t.db, accountId)).toBe(true);
    await q('INSERT INTO sender_account_state (account_id, rule) VALUES ($1, $2)', [accountId, SENDER_RULE]);
    expect(await hasSenderBacklog(t.db, accountId)).toBe(false);
  });

  describe('the backfill', () => {
    const deps = (headers: Map<number, string>) => ({
      db: t.db,
      log: { warn() {}, info() {}, debug() {} },
      sleep: async () => {},
      withClient: async (_id: string, fn: (c: unknown) => Promise<unknown>) =>
        fn({
          async getMailboxLock(path: string) {
            return { path, release() {} };
          },
          async fetchAll(range: string) {
            return range
              .split(',')
              .map(Number)
              .filter((u) => headers.has(u))
              .map((u) => ({
                uid: u,
                seq: u,
                flags: new Set<string>(),
                internalDate: new Date(),
                headers: Buffer.from(headers.get(u) as string),
              }));
          },
        }),
    });
    const headerOf = (host: string, n: number) =>
      [
        AR(host),
        `Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by ${host} (Postfix) with ESMTPS id ${n}`,
        'From: Anna <anna@sender.com>',
        'To: me@example.ch',
        'Subject: Plan',
        `Message-ID: <b${n}@sender.com>`,
        '',
        '',
      ].join('\r\n');
    const seed = async (n: number) => {
      for (let i = 1; i <= n; i++)
        await q(
          `INSERT INTO messages (account_id, uid, folder, message_id, subject, date) VALUES ($1, $2, 'INBOX', $3, 's', now() - make_interval(mins => $4::int))`,
          [accountId, i, `<b${i}@sender.com>`, i],
        );
    };

    it('learns the name from the headers of the newest INBOX mails and then judges the backlog', async () => {
      await seed(6);
      const headers = new Map([...Array(6).keys()].map((i) => [i + 1, headerOf(A, i + 1)]));
      await backfillSenders(deps(headers) as never, accountId);
      expect(await trusted()).toBe(A);
      expect(await verdicts()).toEqual([true, true, true, true, true, true]);
    });

    it('with no majority nothing is written: the mails stay unknown, not false', async () => {
      await seed(3);
      const headers = new Map([
        [1, headerOf(A, 1)],
        [2, headerOf(B, 2)],
        [3, headerOf('mx.c.example', 3)],
      ]);
      const logged: Record<string, unknown>[] = [];
      // Seven hours later: the test before this one learnt for the same account, and it is asked every six hours at most.
      const d = { ...deps(headers), now: () => Date.now() + 7 * 3_600_000 };
      d.log.info = ((o: Record<string, unknown>) => logged.push(o)) as never;
      await backfillSenders(d as never, accountId);
      // The names seen are logged all the same: this is the case somebody has to look into.
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        reasons: { unknown_server: 3 },
        receivedBy: { [A]: 1, [B]: 1, 'mx.c.example': 1 },
        authservId: { [A]: 1, [B]: 1, 'mx.c.example': 1 },
      });
      expect(JSON.stringify(logged)).not.toContain('sender.com');
      expect(await trusted()).toBeNull();
      expect(await verdicts()).toEqual([null, null, null]);
    });
  });
});
