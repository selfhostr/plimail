import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MessageRow } from '../sync/exec/rows.ts';
import { upsertMessages } from '../sync/exec/store.ts';
import { accountLookups, storedNormalizedSubject } from './threading.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const OWNER = 'me@example.com';

type Spec = {
  mid: string;
  subject?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  refs?: string;
  irt?: string;
  bulk?: boolean;
  folder?: string;
};

describe.skipIf(!url)('read-model columns on the sync insert path (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let uid = 0;
  const base = Date.now() - 10 * 86_400_000;

  const row = (s: Spec): MessageRow => {
    uid++;
    return {
      uid,
      messageId: s.mid,
      subject: s.subject ?? 'Hello',
      fromName: '',
      fromEmail: s.from ?? 'anna@partner.com',
      to: (s.to ?? [OWNER]).map((email) => ({ name: '', email })),
      cc: (s.cc ?? []).map((email) => ({ name: '', email })),
      replyTo: [],
      inReplyTo: s.irt ?? null,
      references: s.refs ?? null,
      date: new Date(base + uid * 60_000),
      flags: [],
      isRead: false,
      isStarred: false,
      hasAttachments: false,
      isBulk: s.bulk ?? false,
      listUnsubscribe: null,
      listUnsubscribePost: null,
      providerMsgid: null,
      senderName: null,
      senderEmail: null,
      deliveryAddresses: [],
    };
  };

  /** Writes the messages one batch per message (as a trickle of new mail) or all in one batch. */
  const sync = async (specs: Spec[], mode: 'one-by-one' | 'one-batch') => {
    const byFolder = (list: Spec[]) => {
      const out = new Map<string, MessageRow[]>();
      for (const s of list) {
        const f = s.folder ?? 'INBOX';
        out.set(f, [...(out.get(f) ?? []), row(s)]);
      }
      return out;
    };
    if (mode === 'one-by-one') {
      for (const s of specs)
        for (const [f, rows] of byFolder([s])) await upsertMessages(db, accountId, f, rows);
    } else {
      for (const [f, rows] of byFolder(specs)) await upsertMessages(db, accountId, f, rows);
    }
  };

  const threads = async () => {
    const rows = await db
      .selectFrom('messages')
      .select(['message_id', 'folder', 'thread_id'])
      .where('account_id', '=', accountId)
      .execute();
    return Object.fromEntries(
      rows.map((r) => [`${r.message_id}${r.folder === 'INBOX' ? '' : ` ${r.folder}`}`, r.thread_id]),
    );
  };

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('readmodel-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', $2) RETURNING id`,
      [u.rows[0].id, OWNER],
    );
    accountId = a.rows[0].id;
    await pool.query(`INSERT INTO account_aliases (account_id, name, email) VALUES ($1, 'Support', $2)`, [
      accountId,
      'Support@Example.com',
    ]);
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = $1', [accountId]);
  });
  afterAll(async () => {
    await pool.end();
  });

  describe.each(['one-by-one', 'one-batch'] as const)('%s', (mode) => {
    it('puts a reply in its parent thread, and a reply to the reply too', async () => {
      await sync(
        [
          { mid: '<p>', subject: 'Plan' },
          {
            mid: '<r1>',
            subject: 'Re: Plan',
            from: OWNER,
            to: ['anna@partner.com'],
            irt: '<p>',
            refs: '<p>',
          },
          { mid: '<r2>', subject: 'Re: Plan', irt: '<r1>' },
        ],
        mode,
      );
      expect(await threads()).toEqual({ '<p>': '<p>', '<r1>': '<p>', '<r2>': '<p>' });
    });

    it('merges a reply synced before the message it answers', async () => {
      // <c> names only its parent <b>; <b> turns out to answer <a>.
      await sync(
        [
          { mid: '<a>', subject: 'Trip' },
          { mid: '<c>', subject: 'Re: Trip', irt: '<b>' },
          { mid: '<b>', subject: 'Re: Trip', from: OWNER, to: ['anna@partner.com'], irt: '<a>', refs: '<a>' },
        ],
        mode,
      );
      expect(await threads()).toEqual({ '<a>': '<a>', '<b>': '<a>', '<c>': '<a>' });
    });

    it('converges when the root arrives last', async () => {
      await sync(
        [
          { mid: '<y>', subject: 'Re: Q', refs: '<x>', irt: '<x>' },
          { mid: '<z>', subject: 'Re: Q', refs: '<x> <y>', irt: '<y>' },
          { mid: '<x>', subject: 'Q', from: OWNER, to: ['anna@partner.com'] },
        ],
        mode,
      );
      expect(await threads()).toEqual({ '<x>': '<x>', '<y>': '<x>', '<z>': '<x>' });
    });

    it('joins a header-less exchange by subject, and a prefixed follow-up from the same sender', async () => {
      await sync(
        [
          { mid: '<o1>', subject: 'Project update' },
          { mid: '<o2>', subject: 'RE: Project update', from: OWNER, to: ['anna@partner.com'] },
          { mid: '<o3>', subject: 'RE: RE: Project update' },
          { mid: '<o4>', subject: 'AW: Project update' },
          { mid: '<q1>', subject: 'Quarterly numbers', cc: ['bob@partner.com'] },
          { mid: '<q2>', subject: 'Quarterly numbers', from: 'bob@partner.com', to: ['anna@partner.com'] },
        ],
        mode,
      );
      expect(await threads()).toEqual({
        '<o1>': '<o1>',
        '<o2>': '<o1>',
        '<o3>': '<o1>',
        '<o4>': '<o1>',
        '<q1>': '<q1>',
        '<q2>': '<q1>',
      });
    });

    // The cases migration 0068 (#649) split out of old data, arriving as new mail.
    it('keeps receipts, statements and digests from one sender apart', async () => {
      const subject = 'Order Confirmation for Eldridge from King David';
      await sync(
        [
          { mid: '<d1>', subject, from: 'no-reply@doordash.com' },
          { mid: '<d2>', subject, from: 'no-reply@doordash.com' },
          { mid: '<d3>', subject, from: 'no-reply@doordash.com' },
          { mid: '<d3>', subject, from: 'no-reply@doordash.com', folder: 'Archive' },
          { mid: '<s1>', subject: 'Your statement', from: 'statements@bank.example' },
          { mid: '<s2>', subject: 'Your statement', from: 'Statements@Bank.example' },
          { mid: '<w1>', subject: 'Weekly digest', from: 'digest@news.example', to: ['digest@news.example'] },
          { mid: '<w2>', subject: 'Weekly digest', from: 'digest@news.example', to: ['digest@news.example'] },
        ],
        mode,
      );
      expect(await threads()).toEqual({
        '<d1>': '<d1>',
        '<d2>': '<d2>',
        '<d3>': '<d3>',
        '<d3> Archive': '<d3>',
        '<s1>': '<s1>',
        '<s2>': '<s2>',
        '<w1>': '<w1>',
        '<w2>': '<w2>',
      });
    });

    it('lets bulk mail hold a thread only for mail addressed to its sender', async () => {
      await sync(
        [
          { mid: '<b1>', subject: 'Lunch' },
          {
            mid: '<b2>',
            subject: 'Re: Lunch',
            from: 'carol@list.example',
            to: ['dave@partner.com'],
            bulk: true,
          },
          { mid: '<b3>', subject: 'Lunch', from: 'dave@partner.com' },
          { mid: '<t1>', subject: 'Survey', from: 'team@vendor.example', bulk: true },
          { mid: '<t2>', subject: 'RE: Survey', from: OWNER, to: ['team@vendor.example'] },
          { mid: '<t3>', subject: 'Survey', from: OWNER, to: ['team@vendor.example'] },
          {
            mid: '<l1>',
            subject: 'Meetup',
            from: 'list@lists.example',
            to: ['frank@partner.com'],
            bulk: true,
          },
          { mid: '<l2>', subject: 'Meetup', from: 'frank@partner.com' },
        ],
        mode,
      );
      expect(await threads()).toEqual({
        '<b1>': '<b1>',
        '<b2>': '<b2>',
        '<b3>': '<b3>',
        '<t1>': '<t1>',
        '<t2>': '<t1>',
        '<t3>': '<t1>',
        '<l1>': '<l1>',
        '<l2>': '<l2>',
      });
    });

    it('treats an alias as the account itself, and grows a chain from the root', async () => {
      await sync(
        [
          {
            mid: '<a1>',
            subject: 'Ticket received',
            from: 'support@example.com',
            to: ['customer@else.example'],
          },
          {
            mid: '<a2>',
            subject: 'Ticket received',
            from: 'alerts@tracker.example',
            to: ['support@example.com'],
          },
          { mid: '<p1>', subject: 'Planning', from: 'xavier@else.example' },
          { mid: '<p4>', subject: 'Planning', from: 'carol@partner.com', to: ['xavier@else.example'] },
          { mid: '<p5>', subject: 'Planning', from: 'dave@partner.com', to: ['carol@partner.com'] },
        ],
        mode,
      );
      expect(await threads()).toEqual({
        '<a1>': '<a1>',
        '<a2>': '<a2>',
        '<p1>': '<p1>',
        '<p4>': '<p1>',
        '<p5>': '<p1>',
      });
    });

    // <z4> shows that <z2> answers <z1>: the two threads become one.
    it('prefers the first reference, else the newest known one, else the root id', async () => {
      await sync(
        [
          { mid: '<z1>', subject: 'Budget', from: 'boss@corp.example' },
          { mid: '<z2>', subject: 'Budget', from: 'boss@corp.example' },
          { mid: '<z3>', subject: 'Re: Budget', from: 'c@corp.example', irt: '<z2>', refs: '<gone> <z2>' },
          { mid: '<z4>', subject: 'Re: Budget', from: 'c@corp.example', irt: '<z2>', refs: '<z1> <z2>' },
          { mid: '<z5>', subject: 'Re: Budget', from: 'c@corp.example', irt: '<lost>', refs: '<gone>' },
        ],
        mode,
      );
      expect(await threads()).toEqual({
        '<z1>': '<z1>',
        '<z2>': '<z1>',
        '<z3>': '<z1>',
        '<z4>': '<z1>',
        '<z5>': '<gone>',
      });
    });
  });

  it('lets later rows of a batch see the moves of earlier ones, as a row-by-row write would', async () => {
    // Stored: <q> waits for <m>, our <r> waits for <x>.
    await sync(
      [
        { mid: '<q>', subject: 'Plan', from: 'zed@else.example', refs: '<m>' },
        { mid: '<r>', subject: 'Plan', from: OWNER, to: ['anna@partner.com'], irt: '<x>' },
      ],
      'one-by-one',
    );
    // <m> joins <r>'s thread by subject, so <q> follows it to <x>; <x> then names <q> as its
    // root and must find <x>, not the stale <m> (which would loop <m> and <x> into each other).
    await sync(
      [
        { mid: '<m>', subject: 'AW: Plan' },
        { mid: '<x>', subject: 'Re: Plan', refs: '<q>' },
      ],
      'one-batch',
    );
    expect(await threads()).toEqual({ '<q>': '<x>', '<r>': '<x>', '<m>': '<x>', '<x>': '<x>' });
  });

  it('carries a stored row along a chain of moves within one batch', async () => {
    await sync(
      [
        { mid: '<a>', subject: 'Root' },
        { mid: '<d>', subject: 'Re: Root', refs: '<m1>' },
      ],
      'one-by-one',
    );
    // <m1> waits for <m2>, and <m2> answers <a>: <d> must end with <a>, not stop at <m2>.
    await sync(
      [
        { mid: '<m1>', subject: 'Re: Root', refs: '<m2>' },
        { mid: '<m2>', subject: 'Re: Root', refs: '<a>' },
      ],
      'one-batch',
    );
    expect(await threads()).toEqual({ '<a>': '<a>', '<d>': '<a>', '<m1>': '<a>', '<m2>': '<a>' });
  });

  it('stores the distinct sender and delivery addresses, and keeps them over a thinner fetch', async () => {
    const full = {
      ...row({ mid: '<s1>' }),
      senderName: 'List',
      senderEmail: 'bounce@list.example',
      deliveryAddresses: ['me@example.com', 'alias@example.com'],
    };
    await upsertMessages(db, accountId, 'INBOX', [full]);
    await upsertMessages(db, accountId, 'INBOX', [
      { ...full, senderName: null, senderEmail: null, deliveryAddresses: [] },
    ]);
    const stored = await db
      .selectFrom('messages')
      .select(['sender_name', 'sender_email', 'delivery_addresses'])
      .where('account_id', '=', accountId)
      .executeTakeFirstOrThrow();
    expect(stored).toEqual({
      sender_name: 'List',
      sender_email: 'bounce@list.example',
      delivery_addresses: ['me@example.com', 'alias@example.com'],
    });
  });

  it('ignores deleted and old candidates for the subject fallback', async () => {
    await sync([{ mid: '<k1>', subject: 'Keys', from: OWNER, to: ['anna@partner.com'] }], 'one-by-one');
    await pool.query(`UPDATE messages SET is_deleted = true WHERE message_id = '<k1>'`);
    await sync([{ mid: '<old>', subject: 'Car', from: OWNER, to: ['anna@partner.com'] }], 'one-by-one');
    await pool.query(`UPDATE messages SET date = now() - interval '91 days' WHERE message_id = '<old>'`);
    await sync(
      [
        { mid: '<k2>', subject: 'Keys' },
        { mid: '<c2>', subject: 'Car' },
      ],
      'one-by-one',
    );
    const t = await threads();
    expect([t['<k2>'], t['<c2>']]).toEqual(['<k2>', '<c2>']);
  });

  it('agrees with the generated normalized_subject column', async () => {
    const subjects = [
      'Re: Re: Re: Re: X',
      ' Re: x',
      'RE:  AW:Fwd: Hello  ',
      'Ynt:odp: tr:  Mixed Case',
      '',
      'ref:',
    ];
    await sync(
      subjects.map((subject, i) => ({ mid: `<n${i}>`, subject })),
      'one-batch',
    );
    const rows = await db
      .selectFrom('messages')
      .select(['subject', 'normalized_subject'])
      .where('account_id', '=', accountId)
      .execute();
    expect(rows).toHaveLength(subjects.length);
    for (const r of rows) expect(storedNormalizedSubject(r.subject)).toBe(r.normalized_subject);
  });
  it('reads the stored mail of several subjects in one query, as it reads each one alone', async () => {
    await sync(
      [
        { mid: '<s1>', subject: 'Plan' },
        { mid: '<s2>', subject: 'Re: Plan', from: OWNER, to: ['anna@partner.com'] },
        { mid: '<s3>', subject: 'Budget' },
        { mid: '<s4>', subject: 'Re: Budget' },
        { mid: '<s5>', subject: 'Other' },
      ],
      'one-batch',
    );
    const lookups = accountLookups(db, accountId);
    const since = new Date(base - 86_400_000);
    const subjects = ['plan', 'budget', 'other', 'missing'];
    const batched = await (lookups.bySubjects as NonNullable<typeof lookups.bySubjects>)(subjects, since, 1);
    for (const subject of subjects) {
      const alone = await lookups.bySubject(subject, since, 1);
      expect(batched.get(subject) ?? []).toEqual(alone);
    }
    const two = await (lookups.bySubjects as NonNullable<typeof lookups.bySubjects>)(['plan'], since, 10);
    expect(two.get('plan')).toHaveLength(2);
    expect(await (lookups.bySubjects as NonNullable<typeof lookups.bySubjects>)([], since, 10)).toEqual(
      new Map(),
    );
  });
});
