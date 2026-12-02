// Threading cases a conversation view must get right: out-of-order arrival, folders, broken
// Message-IDs, linking messages, accounts kept apart, moves and Gmail's own thread ids.

import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MessageRow } from '../sync/exec/rows.ts';
import { upsertMessages } from '../sync/exec/store.ts';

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
  mid: string | null;
  subject?: string;
  from?: string;
  to?: string[];
  refs?: string;
  irt?: string;
  folder?: string;
  gm?: string;
  category?: string;
  daysAgo?: number;
  /** Names the row in `threads()` when two rows share a Message-ID or have none. */
  key?: string;
};

describe.skipIf(!url)('threading cases (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const accounts: string[] = [];
  let uid = 0;

  const row = (s: Spec): MessageRow => {
    uid++;
    return {
      uid,
      messageId: s.mid,
      subject: s.subject ?? 'Hello',
      fromName: '',
      fromEmail: s.from ?? 'anna@partner.com',
      to: (s.to ?? [OWNER]).map((email) => ({ name: '', email })),
      cc: [],
      replyTo: [],
      inReplyTo: s.irt ?? null,
      references: s.refs ?? null,
      date: new Date(Date.now() - (s.daysAgo ?? 10) * 86_400_000 + uid * 60_000),
      flags: [],
      isRead: false,
      isStarred: false,
      hasAttachments: false,
      isBulk: false,
      listUnsubscribe: null,
      listUnsubscribePost: null,
      providerMsgid: null,
      providerThreadId: s.gm ?? null,
      category: s.category ?? null,
      senderName: null,
      senderEmail: null,
      deliveryAddresses: [],
    };
  };

  const keys = new Map<number, string>();
  const sync = async (accountId: string, specs: Spec[], mode: 'one-by-one' | 'one-batch') => {
    const groups: Array<[string, MessageRow[]]> = [];
    for (const s of specs) {
      const r = row(s);
      if (s.key) keys.set(r.uid, s.key);
      const f = s.folder ?? 'INBOX';
      const last = groups.at(-1);
      if (mode === 'one-batch' && last && last[0] === f) last[1].push(r);
      else groups.push([f, [r]]);
    }
    for (const [f, rows] of groups) await upsertMessages(db, accountId, f, rows);
  };

  const threads = async (accountId: string) => {
    const rows = await db
      .selectFrom('messages')
      .select(['uid', 'message_id', 'folder', 'thread_id'])
      .where('account_id', '=', accountId)
      .execute();
    return Object.fromEntries(
      rows.map((r) => [
        keys.get(Number(r.uid)) ?? `${r.message_id}${r.folder === 'INBOX' ? '' : ` ${r.folder}`}`,
        r.thread_id,
      ]),
    );
  };

  beforeAll(async () => {
    // Two users; the first owns two accounts.
    for (const [user, address] of [
      [0, OWNER],
      [0, 'me@work.example'],
      [1, 'someone@else.example'],
    ] as const) {
      const u =
        user === 0 && accounts.length > 0
          ? await pool.query('SELECT user_id AS id FROM email_accounts WHERE id = $1', [accounts[0]])
          : await pool.query(
              `INSERT INTO users (username, password_hash) VALUES ('threads-' || gen_random_uuid(), 'x') RETURNING id`,
            );
      const a = await pool.query(
        `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', $2) RETURNING id`,
        [u.rows[0].id, address],
      );
      accounts.push(a.rows[0].id);
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = ANY($1::uuid[])', [accounts]);
    keys.clear();
  });
  afterAll(async () => {
    await pool.query(
      'DELETE FROM users WHERE id IN (SELECT user_id FROM email_accounts WHERE id = ANY($1::uuid[]))',
      [accounts],
    );
    await pool.end();
  });

  const me = () => accounts[0] as string;

  describe.each(['one-by-one', 'one-batch'] as const)('%s', (mode) => {
    it('joins a reply whose parent is still to come, across INBOX, Sent and Archive', async () => {
      await sync(
        me(),
        [
          { mid: '<r3>', subject: 'Re: Plan', refs: '<p> <r1> <r2>', irt: '<r2>' },
          { mid: '<r2>', subject: 'Re: Plan', irt: '<r1>', folder: 'Archive' },
          {
            mid: '<r1>',
            subject: 'Re: Plan',
            from: OWNER,
            to: ['anna@partner.com'],
            refs: '<p>',
            folder: 'Sent',
          },
          { mid: '<p>', subject: 'Plan' },
        ],
        mode,
      );
      expect(await threads(me())).toEqual({
        '<p>': '<p>',
        '<r1> Sent': '<p>',
        '<r2> Archive': '<p>',
        '<r3>': '<p>',
      });
    });

    it('threads a reply that has no Message-ID of its own', async () => {
      await sync(
        me(),
        [
          { mid: '<p>', subject: 'Plan' },
          { mid: null, key: 'no-id', subject: 'Re: Plan', refs: '<p>', irt: '<p>' },
        ],
        mode,
      );
      expect(await threads(me())).toEqual({ '<p>': '<p>', 'no-id': '<p>' });
    });

    it('reads an In-Reply-To with a comment, and a parent whose Message-ID lacks its brackets', async () => {
      await sync(
        me(),
        [
          { mid: '<c>', subject: 'Re: Lunch', irt: '<bare@x> (from Anna)' },
          { mid: 'bare@x', subject: 'Lunch', from: OWNER, to: ['anna@partner.com'] },
          { mid: '<d>', subject: 'Re: Lunch', refs: '<bare@x>' },
        ],
        mode,
      );
      const t = await threads(me());
      expect(t['<c>']).toBe(t['bare@x']);
      expect(t['<d>']).toBe(t['bare@x']);
    });

    it('keeps two messages that share a Message-ID apart, and the copies of one together', async () => {
      await sync(
        me(),
        [
          { mid: '<dup@x>', key: 'invoice', subject: 'Invoice 12', from: 'billing@shop.example' },
          { mid: '<dup@x>', key: 'party', subject: 'Party on Friday', from: 'zoe@friends.example' },
          {
            mid: '<dup@x>',
            key: 'invoice copy',
            subject: 'Invoice 12',
            from: 'billing@shop.example',
            folder: 'Archive',
          },
        ],
        mode,
      );
      const t = await threads(me());
      expect(t.invoice).toBe('<dup@x>');
      expect(t['invoice copy']).toBe('<dup@x>');
      expect(t.party).not.toBe('<dup@x>');
      expect(t.party).toBeTruthy();
    });

    it('merges two threads once a message shows they are one, also through a missing message', async () => {
      await sync(
        me(),
        [
          { mid: '<a>', subject: 'Budget' },
          { mid: '<a1>', subject: 'Re: Budget', refs: '<a>' },
          { mid: '<b>', subject: 'Budget figures', from: 'carl@partner.com' },
          { mid: '<b1>', subject: 'Re: Budget figures', refs: '<b>' },
          // Its client kept only the last reference: it waits for <gone>, which never comes.
          { mid: '<c1>', subject: 'Re: Budget', refs: '<gone>' },
          { mid: '<m>', subject: 'Re: Budget', refs: '<a> <gone> <b> <b1>', irt: '<b1>' },
        ],
        mode,
      );
      const t = await threads(me());
      expect(new Set(Object.values(t))).toEqual(new Set(['<a>']));
    });

    it('keeps a thread whose subject changes along the way', async () => {
      await sync(
        me(),
        [
          { mid: '<p>', subject: 'Plan' },
          { mid: '<r1>', subject: 'Re: Plan', from: OWNER, to: ['anna@partner.com'], refs: '<p>' },
          { mid: '<r2>', subject: 'New venue (was: Plan)', refs: '<p> <r1>' },
          {
            mid: '<r3>',
            subject: 'Re: New venue (was: Plan)',
            from: OWNER,
            to: ['anna@partner.com'],
            irt: '<r2>',
          },
        ],
        mode,
      );
      expect(new Set(Object.values(await threads(me())))).toEqual(new Set(['<p>']));
    });

    it('follows Gmail thread ids, and brings an older header thread along', async () => {
      await sync(me(), [{ mid: '<old>', subject: 'Trip' }], mode);
      await sync(
        me(),
        [
          { mid: '<g1>', subject: 'Re: Trip', refs: '<old>', gm: '1771' },
          // Gmail knows these belong together; the headers do not say so.
          { mid: '<g2>', subject: 'Trip, new dates', gm: '1771', folder: '[Gmail]/All Mail' },
          { mid: '<g3>', subject: 'Something else', gm: '1772' },
        ],
        mode,
      );
      const t = await threads(me());
      expect(t['<old>']).toBe(t['<g1>']);
      expect(t['<g2> [Gmail]/All Mail']).toBe(t['<g1>']);
      expect(t['<g3>']).not.toBe(t['<g1>']);
    });
  });

  it('does not let one message glue many threads together', async () => {
    const roots = ['<t1>', '<t2>', '<t3>', '<t4>', '<t5>', '<t6>'];
    await sync(
      me(),
      roots.map((mid, i) => ({ mid, subject: `Topic ${i}`, from: `p${i}@else.example` })),
      'one-batch',
    );
    await sync(me(), [{ mid: '<spam>', subject: 'Re: everything', refs: roots.join(' ') }], 'one-batch');
    const t = await threads(me());
    expect(t['<spam>']).toBe('<t1>');
    for (const mid of roots.slice(1)) expect(t[mid]).toBe(mid);
  });

  it('keeps the thread of a message filed elsewhere, whatever the subject window says', async () => {
    await sync(
      me(),
      [
        { mid: '<o1>', subject: 'Project' },
        { mid: '<o2>', subject: 'RE: Project', from: OWNER, to: ['anna@partner.com'] },
      ],
      'one-by-one',
    );
    expect((await threads(me()))['<o2>']).toBe('<o1>');
    await pool.query(`UPDATE messages SET date = now() - interval '120 days' WHERE account_id = $1`, [me()]);
    // Moved to Archive and recategorised: the destination's sync sees it before the source's.
    await sync(
      me(),
      [
        {
          mid: '<o2>',
          subject: 'RE: Project',
          from: OWNER,
          to: ['anna@partner.com'],
          daysAgo: 120,
          folder: 'Archive',
          category: 'updates',
        },
      ],
      'one-by-one',
    );
    await pool.query(`UPDATE messages SET is_deleted = true WHERE message_id = '<o2>' AND folder = 'INBOX'`);
    await sync(
      me(),
      [
        {
          mid: '<o2>',
          subject: 'RE: Project',
          from: OWNER,
          to: ['anna@partner.com'],
          daysAgo: 120,
          folder: 'Later',
        },
      ],
      'one-by-one',
    );
    const t = await threads(me());
    expect(t['<o2> Archive']).toBe('<o1>');
    expect(t['<o2> Later']).toBe('<o1>');
  });

  it('keeps a copy read from the envelope alone in the thread of the full copy', async () => {
    await sync(me(), [{ mid: '<c>', subject: 'Re: Q', refs: '<a> <b>', irt: '<b>' }], 'one-by-one');
    // The envelope has In-Reply-To but no References.
    await sync(me(), [{ mid: '<c>', subject: 'Re: Q', irt: '<b>', folder: 'Archive' }], 'one-by-one');
    const t = await threads(me());
    expect(t['<c> Archive']).toBe(t['<c>']);
  });

  it('never threads across accounts or users', async () => {
    const [mine, work, other] = accounts as [string, string, string];
    await sync(
      mine,
      [
        { mid: '<a>', subject: 'Plan' },
        { mid: '<b>', subject: 'Other', from: 'carl@x.example' },
      ],
      'one-batch',
    );
    // The same mail reaches a second account of the same user and another user's account,
    // and there a message links <a> and <b>.
    for (const acc of [work, other])
      await sync(
        acc,
        [
          { mid: '<r>', subject: 'Re: Plan', refs: '<a>', to: ['me@work.example'] },
          { mid: '<m>', subject: 'Re: Plan', refs: '<a> <b>', to: ['me@work.example'] },
          { mid: '<h>', subject: 'Re: Other', from: 'me@work.example', to: ['carl@x.example'] },
        ],
        'one-by-one',
      );
    expect(await threads(mine)).toEqual({ '<a>': '<a>', '<b>': '<b>' });
    const w = await threads(work);
    expect(w['<h>']).toBe('<h>');
    expect(w['<r>']).toBe(w['<m>']);
  });
});
