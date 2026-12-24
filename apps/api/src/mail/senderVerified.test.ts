// `messages.sender_verified` written by the sync (specs/api/mail-sender-verified.md): the header of the server that
// received the mail, a seal of this instance, and what a sender can add to a mail of his own.
import { type MessageRow, SENDER_RULE, upsertMessages } from '@plimail/imap';
import { evidenceOf, parseHeadersOnly } from '@plimail/mime';
import { buildMessage, renderRaw, validateSendInput } from '@plimail/smtp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sealOf } from '../send/seal.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';

const ME = 'me@example.ch';
const SERVER = 'mail.example.ch';

type Spec = {
  mid?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  date?: string;
  /** Header lines above the Received line of our server (a milter writes there). */
  top?: string[];
  /** Header lines below it (what the sender wrote, or a relay). */
  below?: string[];
  folder?: string;
};

const AR_PASS = `Authentication-Results: ${SERVER}; dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com`;

describe('sender_verified at sync', () => {
  let t: TestDb;
  let accountId = '';
  let other = '';
  let uid = 0;
  const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

  const rowOf = (s: Spec): MessageRow => {
    uid++;
    const from = s.from ?? 'anna@sender.com';
    const block = [
      ...(s.top ?? []),
      `Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by ${SERVER} (Postfix) with ESMTPS id ${uid}`,
      ...(s.below ?? []),
      `From: Anna <${from}>`,
      `To: ${(s.to ?? [ME]).join(', ')}`,
      ...(s.cc ? [`Cc: ${s.cc.join(', ')}`] : []),
      `Subject: ${s.subject ?? 'Plan'}`,
      `Date: ${s.date ?? 'Mon, 21 Dec 2026 08:00:00 +0000'}`,
      `Message-ID: ${s.mid ?? `<m${uid}@sender.com>`}`,
      '',
      '',
    ].join('\r\n');
    const h = parseHeadersOnly(Buffer.from(block));
    return {
      uid,
      messageId: h.messageId,
      subject: h.subject,
      fromName: 'Anna',
      fromEmail: from,
      to: h.to,
      cc: h.cc,
      replyTo: [],
      inReplyTo: null,
      references: null,
      date: new Date(),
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

  const sync = async (specs: Spec[], account = accountId, folder?: string) => {
    for (const s of specs) await upsertMessages(t.db, account, folder ?? s.folder ?? 'INBOX', [rowOf(s)]);
  };
  const failures = async () =>
    Object.fromEntries(
      (await q('SELECT message_id, sender_failed FROM messages WHERE account_id = $1', [accountId])).map(
        (r) => [r.message_id as string, r.sender_failed as boolean | null],
      ),
    );
  const verdicts = async (account = accountId) =>
    Object.fromEntries(
      (await q('SELECT message_id, sender_verified FROM messages WHERE account_id = $1', [account])).map(
        (r) => [r.message_id as string, r.sender_verified as boolean | null],
      ),
    );

  /** What this instance records when it sends: the seal of a built message, as `PgSendStore.recordSeal` writes it. */
  const seal = async (spec: {
    mid: string;
    from?: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    date?: Date;
  }) => {
    const built = buildMessage(
      validateSendInput({
        accountId: 'a',
        to: spec.to,
        cc: spec.cc ?? [],
        bcc: spec.bcc ?? [],
        subject: spec.subject ?? 'Plan',
        body: 'Hi',
      }),
      {
        fromName: 'Anna',
        fromEmail: spec.from ?? 'anna@example.ch',
        replyTo: null,
        signature: null,
        plaintextEmail: true,
      },
      { sanitizeCompose: (h: string) => h, toText: (h: string) => h } as never,
      [],
      { messageId: spec.mid, date: spec.date ?? new Date('2026-12-21T08:00:00Z') },
    );
    const s = sealOf(built);
    await q('INSERT INTO sent_seals (message_id, digest, user_id, recipients) VALUES ($1, $2, $3, $4)', [
      s.messageId,
      s.digest,
      userId,
      s.recipients,
    ]);
    return built;
  };
  let userId = '';

  beforeAll(async () => {
    t = await createTestDb();
    userId = (
      await q(
        `INSERT INTO users (username, password_hash) VALUES ('sv-' || gen_random_uuid(), 'x') RETURNING id`,
      )
    )[0].id;
    accountId = (
      await q(`INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'm', $2) RETURNING id`, [
        userId,
        ME,
      ])
    )[0].id;
    other = (
      await q(`INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'o', $2) RETURNING id`, [
        userId,
        'other@example.ch',
      ])
    )[0].id;
  });
  beforeEach(async () => {
    await q('DELETE FROM messages');
    await q('DELETE FROM sent_seal_claims');
    await q('DELETE FROM sent_seals');
    await q('DELETE FROM folders');
    await q('DELETE FROM sender_server_votes');
    await q('DELETE FROM sender_account_state');
    await q('UPDATE email_accounts SET trusted_authserv_id = NULL, folder_mappings = $1', ['{}']);
    // Both accounts have received enough mail from SERVER for it to be their server (see senderLearn.test.ts for the learning).
    await q('INSERT INTO sender_account_state (account_id, rule) SELECT id, $1 FROM email_accounts', [
      SENDER_RULE,
    ]);
    for (const account of [accountId, other])
      for (let i = 0; i < 5; i++)
        await q(
          `INSERT INTO sender_server_votes (account_id, uid, host, received_at) VALUES ($1, $2, $3, now() - make_interval(days => 40))`,
          [account, 90_000 + i, SERVER],
        );
  });
  afterAll(async () => {
    await t.close();
  });

  describe('the header of the server that received the mail', () => {
    it('verifies a mail its server vouches for, and learns the server from the Received line', async () => {
      await sync([{ mid: '<ok@sender.com>', top: [AR_PASS] }]);
      expect(await verdicts()).toEqual({ '<ok@sender.com>': true });
      const [a] = await q('SELECT trusted_authserv_id FROM email_accounts WHERE id = $1', [accountId]);
      expect(a.trusted_authserv_id).toBe(SERVER);
    });

    it('does not take the name of the server from an Authentication-Results header', async () => {
      // The first mail is the attacker's, direct to our server; its header names another host.
      await sync([
        {
          mid: '<forged@sender.com>',
          below: ['Authentication-Results: mx.attacker.test; dmarc=pass header.from=sender.com'],
        },
      ]);
      const [a] = await q('SELECT trusted_authserv_id FROM email_accounts WHERE id = $1', [accountId]);
      expect(a.trusted_authserv_id).toBe(SERVER);
      expect(await verdicts()).toEqual({ '<forged@sender.com>': false });
    });

    it('ignores a pass the sender wrote under the real failure of the server', async () => {
      await sync([
        {
          mid: '<fake@sender.com>',
          top: [`Authentication-Results: ${SERVER}; dmarc=fail header.from=sender.com`],
          below: [AR_PASS],
        },
      ]);
      expect(await verdicts()).toEqual({ '<fake@sender.com>': false });
      expect(await failures()).toEqual({ '<fake@sender.com>': true });
    });

    it('keeps a failure the server reports apart from a server that says nothing, and never changes it', async () => {
      const mails = [
        { mid: '<pass@sender.com>', top: [AR_PASS] },
        { mid: '<none@sender.com>', top: [`Authentication-Results: ${SERVER}; dkim=none; dmarc=none`] },
        { mid: '<silent@sender.com>' },
        { mid: '<fail@sender.com>', top: [`Authentication-Results: ${SERVER}; dmarc=fail`] },
      ];
      const rows = mails.map(rowOf);
      await upsertMessages(t.db, accountId, 'INBOX', rows);
      const expected = {
        '<pass@sender.com>': false,
        '<none@sender.com>': false,
        '<silent@sender.com>': false,
        '<fail@sender.com>': true,
      };
      expect(await failures()).toEqual(expected);
      // A mail judged before the failure was kept stays unknown, whatever a later sync reads.
      await q('UPDATE messages SET sender_failed = NULL WHERE account_id = $1', [accountId]);
      await upsertMessages(t.db, accountId, 'INBOX', rows);
      expect(new Set(Object.values(await failures()))).toEqual(new Set([null]));
    });

    it('does not verify a mail in the Junk folder, or one the server stamped with no pass', async () => {
      await q(
        `INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, 'Junk', 'Junk', '/', '\\Junk')`,
        [accountId],
      );
      await sync([{ mid: '<spam@sender.com>', top: [AR_PASS], folder: 'Junk' }]);
      await sync([
        {
          mid: '<nopass@sender.com>',
          top: [`Authentication-Results: ${SERVER}; spf=pass smtp.mailfrom=sender.com`],
        },
      ]);
      expect(await verdicts()).toEqual({ '<spam@sender.com>': false, '<nopass@sender.com>': false });
    });

    it('keeps the verdict of a mail the next sync reads again', async () => {
      const row = rowOf({ mid: '<same@sender.com>', top: [AR_PASS] });
      await upsertMessages(t.db, accountId, 'INBOX', [row]);
      // The same uid read again, now with a header that would say no: what was decided stays.
      const again = rowOf({ mid: '<same@sender.com>' });
      await upsertMessages(t.db, accountId, 'INBOX', [{ ...again, uid: row.uid }]);
      expect(await verdicts()).toEqual({ '<same@sender.com>': true });
    });
  });

  describe('a mail this instance sent to one of its own accounts', () => {
    const colleague = 'anna@example.ch';

    it('is verified with no header at all, when the seal matches and this account was sent it', async () => {
      await seal({ mid: '<s1@example.ch>', to: [ME] });
      await sync([{ mid: '<s1@example.ch>', from: colleague, to: [ME] }]);
      expect(await verdicts()).toEqual({ '<s1@example.ch>': true });
    });

    it('is not verified for an account that only got a copy outside the envelope', async () => {
      await seal({ mid: '<s2@example.ch>', to: ['someone@example.ch'], bcc: ['bcc@example.ch'] });
      await sync([{ mid: '<s2@example.ch>', from: colleague, to: ['someone@example.ch'] }]);
      expect(await verdicts()).toEqual({ '<s2@example.ch>': false });
    });

    it('is verified for a Bcc recipient: the envelope is what counts', async () => {
      await seal({ mid: '<s3@example.ch>', to: ['someone@example.ch'], bcc: [ME] });
      await sync([{ mid: '<s3@example.ch>', from: colleague, to: ['someone@example.ch'] }]);
      expect(await verdicts()).toEqual({ '<s3@example.ch>': true });
    });

    it('is not verified when anything the seal covers changed (subject, sender, recipients, date)', async () => {
      await seal({ mid: '<s4@example.ch>', to: [ME], subject: 'Plan' });
      const copies = [
        { from: colleague, to: [ME], subject: 'Plan, changed' },
        { from: 'eve@example.ch', to: [ME] },
        { from: colleague, to: [ME, 'eve@example.ch'] },
        { from: colleague, to: [ME], date: 'Mon, 21 Dec 2026 09:00:00 +0000' },
      ];
      for (const [i, c] of copies.entries()) await sync([{ mid: '<s4@example.ch>', ...c, folder: `F${i}` }]);
      const rows = await q('SELECT sender_verified FROM messages WHERE account_id = $1', [accountId]);
      expect(rows.map((r) => r.sender_verified)).toEqual([false, false, false, false]);
    });

    it('does not take a Message-ID alone, or an address alone', async () => {
      await sync([{ mid: '<s5@example.ch>', from: colleague, to: [ME] }]);
      expect(await verdicts()).toEqual({ '<s5@example.ch>': false });
    });

    it('serves one message per account: a second one with the same Message-ID is not verified', async () => {
      await seal({ mid: '<s6@example.ch>', to: [ME] });
      await sync([{ mid: '<s6@example.ch>', from: colleague, to: [ME] }]);
      await sync([{ mid: '<s6@example.ch>', from: colleague, to: [ME], folder: 'Archive' }]);
      const rows = await q(
        'SELECT folder, sender_verified FROM messages WHERE account_id = $1 ORDER BY folder',
        [accountId],
      );
      expect(rows.map((r) => [r.folder, r.sender_verified])).toEqual([
        ['Archive', false],
        ['INBOX', true],
      ]);
    });

    it('lets the same mail moved to another folder keep its result, when no other copy is left', async () => {
      await seal({ mid: '<s7@example.ch>', to: [ME] });
      await sync([{ mid: '<s7@example.ch>', from: colleague, to: [ME] }]);
      await q('DELETE FROM messages WHERE account_id = $1', [accountId]);
      await sync([{ mid: '<s7@example.ch>', from: colleague, to: [ME], folder: 'Archive' }]);
      expect(await verdicts()).toEqual({ '<s7@example.ch>': true });
    });

    it('never overrides a failure written by the server', async () => {
      await seal({ mid: '<s8@example.ch>', to: [ME] });
      await sync([
        {
          mid: '<s8@example.ch>',
          from: colleague,
          to: [ME],
          top: [
            `Authentication-Results: ${SERVER}; dkim=fail header.d=example.ch; dmarc=fail header.from=example.ch`,
          ],
        },
      ]);
      expect(await verdicts()).toEqual({ '<s8@example.ch>': false });
    });

    it('does not serve a seal older than 30 days', async () => {
      await seal({ mid: '<s9@example.ch>', to: [ME] });
      await q(`UPDATE sent_seals SET created_at = now() - interval '31 days'`);
      await sync([{ mid: '<s9@example.ch>', from: colleague, to: [ME] }]);
      expect(await verdicts()).toEqual({ '<s9@example.ch>': false });
    });

    it('is read the same on the sending side as on the receiving side', async () => {
      const built = await seal({
        mid: '<s10@example.ch>',
        to: ['Bob <bob@example.ch>'],
        cc: ['carl@example.ch'],
        subject: 'Été à Zürich',
      });
      const raw = await renderRaw(built.mail);
      const evidence = evidenceOf(raw, parseHeadersOnly(raw));
      expect(evidence?.seal).toBe(sealOf(built).digest);
    });
  });

  it('writes nothing for an account of another user than the sender: a seal serves its recipients only', async () => {
    await seal({ mid: '<s11@example.ch>', to: ['other@example.ch'] });
    await sync([{ mid: '<s11@example.ch>', from: 'anna@example.ch', to: [ME] }]);
    await sync([{ mid: '<s11@example.ch>', from: 'anna@example.ch', to: ['other@example.ch'] }], other);
    expect(await verdicts()).toEqual({ '<s11@example.ch>': false });
    expect(await verdicts(other)).toEqual({ '<s11@example.ch>': true });
  });
});
