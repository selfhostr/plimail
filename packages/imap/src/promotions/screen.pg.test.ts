// The Promotions folder on new mail, on a real PostgreSQL and a scripted IMAP server that really holds the mail: after
// each case every mail is counted, on the server and in the database (nothing lost, nothing twice).
import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMessage, fakeClient } from '../actions/fakeClient.ts';
import { MoveGuards } from '../actions/moveGuard.ts';
import type { WithClient } from '../actions/types.ts';
import { applyRulesToNewMessages } from '../rules/apply.ts';
import { type PromotionsDeps, promotionEvidence, screenPromotions } from './screen.ts';
import {
  claimMoves,
  FORGET_AFTER_DAYS,
  promotionCandidates,
  promotionsAccount,
  pruneMoves,
  rememberFolder,
} from './store.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const lines: string[] = [];
const note = (fields: unknown, message?: string) =>
  void lines.push(`${JSON.stringify(fields)} ${message ?? ''}`);
const log = {
  debug() {},
  info: note,
  warn: note,
  error: note,
  fatal() {},
  trace() {},
  child: () => log,
} as never;

describe.skipIf(!url)('promotions of new mail (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, log);
  const q = async (text: string, values: unknown[] = []) => (await pool.query(text, values)).rows;
  let userId = '';
  let accountId = '';
  let boxes: Record<string, FakeMessage[]>;
  let server: ReturnType<typeof fakeClient>;
  let nextUid = 0;
  let cut: 'before' | 'after' | null = null;
  let answers = true;
  let capabilities = ['MOVE', 'UIDPLUS'];
  let namesUids = true;

  const connect = () => {
    server = fakeClient({
      capabilities,
      folders: boxes,
      onMove: (uids, dest) => {
        if (cut === 'before') throw new Error('Connection not available');
        if (!answers) return false;
        const uidMap = new Map<number, number>();
        for (const uid of uids) {
          const m = boxes.INBOX?.find((x) => x.uid === uid);
          if (!m) continue;
          uidMap.set(uid, ++nextUid);
          boxes[dest]?.push({ ...m, uid: nextUid });
        }
        boxes.INBOX = (boxes.INBOX ?? []).filter((m) => !uids.includes(m.uid));
        if (cut === 'after') throw new Error('Connection closed');
        return { path: 'INBOX', destination: dest, ...(namesUids ? { uidMap } : {}) };
      },
    });
  };
  const withClient: WithClient = async (_id, fn) => fn(server.client);
  const deps = (o: Partial<PromotionsDeps> = {}): PromotionsDeps => ({
    db,
    withClient,
    log,
    moveGuard: new MoveGuards(),
    ...o,
  });

  type Mail = {
    from?: string;
    subject?: string;
    messageId?: string | null;
    date?: Date;
    bulk?: boolean;
    headers?: string;
    structure?: object;
    columns?: Record<string, unknown>;
  };
  async function arrive(o: Mail = {}): Promise<string> {
    const uid = ++nextUid;
    const messageId = o.messageId === undefined ? `<m${uid}@shop.example>` : o.messageId;
    const from = o.from ?? 'news@shop.example';
    const subject = o.subject ?? 'Soldes : -50 % sur tout';
    const date = o.date ?? new Date();
    const extra = Object.entries(o.columns ?? {});
    const [row] = await q(
      `INSERT INTO messages (account_id, folder, uid, message_id, from_email, from_name, subject, date, is_bulk
         ${extra.map(([k]) => `, ${k}`).join('')})
       VALUES ($1, 'INBOX', $2, $3, $4, 'Shop', $5, $6, $7 ${extra.map((_, i) => `, $${i + 8}`).join('')}) RETURNING id`,
      [accountId, uid, messageId, from, subject, date, o.bulk ?? true, ...extra.map(([, v]) => v)],
    );
    boxes.INBOX?.push({
      uid,
      ...(messageId ? { messageId } : {}),
      from,
      subject,
      date: date.toISOString(),
      ...(o.headers ? { headers: o.headers } : {}),
      ...(o.structure ? { structure: o.structure } : {}),
    });
    return row.id as string;
  }

  /** As the engine: the rules, then the promotions. */
  async function screen(ids: string[], o: Partial<PromotionsDeps> = {}) {
    const rules = await applyRulesToNewMessages(
      { db, withClient, log, moveGuard: new MoveGuards() },
      accountId,
      'INBOX',
      ids.map((id) => ({ id })),
    );
    return screenPromotions(deps(o), accountId, rules);
  }
  const mode = (m: string, folder: string | null = 'Promotions', enabled = "now() - interval '1 day'") =>
    q(
      `INSERT INTO account_promotions (account_id, mode, folder, enabled_at) VALUES ($1, $2, $3, ${enabled})
       ON CONFLICT (account_id) DO UPDATE SET mode = $2, folder = $3, enabled_at = ${enabled}`,
      [accountId, m, folder],
    );
  const folderOf = async (id: string) =>
    (await q('SELECT folder FROM messages WHERE id = $1', [id]))[0]?.folder ?? null;
  const memory = async () =>
    (
      await q('SELECT message_id, state FROM promotion_moves WHERE account_id = $1 ORDER BY 1', [accountId])
    ).map((r) => r.state);
  const onServer = () => Object.fromEntries(Object.entries(boxes).map(([k, v]) => [k, v.length]));
  const moves = () => server.calls.filter((c) => c.name === 'messageMove').length;

  beforeAll(async () => {
    userId = (
      await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
        `promo-${Date.now()}-${Math.random()}`,
      ])
    )[0].id;
  });
  afterAll(async () => {
    await q('DELETE FROM users WHERE id = $1', [userId]);
    await db.destroy();
  });
  beforeEach(async () => {
    for (const t of [
      'inbox_rules',
      'block_list',
      'promotion_senders',
      'contacts',
      'address_books',
      'email_accounts',
    ])
      await q(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
    await q(`UPDATE users SET preferences = '{}' WHERE id = $1`, [userId]);
    accountId = (
      await q(
        `INSERT INTO email_accounts (user_id, name, email_address, imap_host) VALUES ($1, 'p', 'me@lab.test', 'mail.lab.test') RETURNING id`,
        [userId],
      )
    )[0].id;
    for (const [path, use] of [
      ['INBOX', null],
      ['Promotions', null],
      ['Sent', '\\Sent'],
      ['Trash', '\\Trash'],
      ['Shops', null],
    ])
      await q('INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, $2, $2, $3)', [
        accountId,
        path,
        use,
      ]);
    boxes = { INBOX: [], Promotions: [], Sent: [], Trash: [], Shops: [] };
    nextUid = 0;
    cut = null;
    answers = true;
    capabilities = ['MOVE', 'UIDPLUS'];
    namesUids = true;
    lines.length = 0;
    connect();
    await mode('on');
  });

  it('files an advert, keeps the rest, and names no subject nor sender in the log', async () => {
    const advert = await arrive();
    const code = await arrive({ subject: 'Votre code de connexion : 482913' });
    const out = await screen([advert, code]);
    expect(out.remaining).toEqual([code]);
    expect(out.notify).toEqual([]);
    expect(await folderOf(advert)).toBe('Promotions');
    expect(onServer()).toMatchObject({ INBOX: 1, Promotions: 1 });
    expect(await memory()).toEqual(['moved']);
    expect(lines.join('\n')).not.toMatch(/shop\.example|Soldes|482913/);
  });

  it('does nothing while it is off, for Gmail, for JMAP and in read-only mode', async () => {
    const id = await arrive();
    await mode('off');
    expect((await screen([id])).remaining).toEqual([id]);
    await mode('on');
    expect((await screen([id], { readOnly: true })).remaining).toEqual([id]);
    await q("UPDATE email_accounts SET imap_host = 'imap.gmail.com' WHERE id = $1", [accountId]);
    expect((await promotionsAccount(db, accountId, false))?.unavailable).toBe('gmail');
    expect((await screen([id])).remaining).toEqual([id]);
    await q("UPDATE email_accounts SET imap_host = 'x.test', protocol = 'jmap' WHERE id = $1", [accountId]);
    expect((await screen([id])).remaining).toEqual([id]);
    expect(moves()).toBe(0);
  });

  it('comes after the rules and the block list: a mail one of them handled is not touched', async () => {
    await q(
      `INSERT INTO inbox_rules (user_id, conditions, actions) VALUES
        ($1, '[{"field":"from","operator":"contains","value":"ruled"}]', '[{"type":"move","value":"Shops"}]'),
        ($1, '[{"field":"from","operator":"contains","value":"starred"}]', '[{"type":"star"}]')`,
      [userId],
    );
    await q(`INSERT INTO block_list (user_id, email_address) VALUES ($1, 'bad@shop.example')`, [userId]);
    const ruled = await arrive({ from: 'ruled@shop.example' });
    const starred = await arrive({ from: 'starred@shop.example' });
    const blocked = await arrive({ from: 'bad@shop.example' });
    const free = await arrive();
    const out = await screen([ruled, starred, blocked, free]);
    expect(out.remaining).toEqual([starred]);
    expect(await Promise.all([ruled, starred, blocked, free].map(folderOf))).toEqual([
      'Shops',
      'INBOX',
      'Trash',
      'Promotions',
    ]);
  });

  it('keeps contacts, people written to, answers, files and refused senders, even for a sender of promotions', async () => {
    const [book] = await q(`INSERT INTO address_books (user_id, name) VALUES ($1, 'Personal') RETURNING id`, [
      userId,
    ]);
    const contact = (email: string, auto: boolean, sent: number) =>
      q(
        `INSERT INTO contacts (address_book_id, user_id, uid, primary_email, emails, is_auto, send_count)
         VALUES ($1, $2, $3, $3, $4, $5, $6)`,
        [
          book.id,
          userId,
          email,
          JSON.stringify([{ value: email }, { value: `second-${email}` }]),
          auto,
          sent,
        ],
      );
    await contact('friend@shop.example', false, 0);
    await contact('auto@shop.example', true, 0);
    await contact('sent@shop.example', true, 2);
    await q(
      `INSERT INTO messages (account_id, folder, uid, message_id, to_addresses, cc_addresses)
       VALUES ($1, 'Sent', 1, '<s@x>', '[{"email":"Written@Shop.example"}]', 'null')`,
      [accountId],
    );
    await q(
      `INSERT INTO promotion_senders (user_id, address, place)
       SELECT $1, x || '@shop.example', 'promotions' FROM unnest(ARRAY['friend','sent','written','news']) x`,
      [userId],
    );
    const stays = [
      await arrive({ from: 'Friend@shop.example' }),
      await arrive({ from: 'second-friend@shop.example' }),
      await arrive({ from: 'sent@shop.example' }),
      await arrive({ from: 'written@shop.example' }),
      await arrive({ columns: { in_reply_to: '<mine@lab.test>' } }),
      await arrive({ subject: 'Re: soldes -20 %' }),
      await arrive({ columns: { has_attachments: true } }),
      await arrive({ structure: { type: 'multipart/mixed', childNodes: [{ type: 'application/pdf' }] } }),
      await arrive({ headers: 'List-Post: <mailto:list@shop.example>\r\n\r\n' }),
      await arrive({ columns: { sender_failed: true } }),
      await arrive({ subject: 'Votre facture de décembre' }),
      await arrive({ messageId: null }),
      await arrive({ bulk: false, from: 'other@shop.example' }),
    ];
    const goes = [
      await arrive({ from: 'auto@shop.example' }),
      await arrive({ bulk: false, subject: 'Bonjour' }),
    ];
    const out = await screen([...stays, ...goes]);
    expect(out.remaining).toEqual(stays);
    expect(await Promise.all(goes.map(folderOf))).toEqual(['Promotions', 'Promotions']);
  });

  it('keeps the mail of a sender the person wants in the inbox', async () => {
    await q(
      `INSERT INTO promotion_senders (user_id, address, place) VALUES ($1, 'news@shop.example', 'inbox')`,
      [userId],
    );
    const id = await arrive({ from: 'News@Shop.example' });
    expect((await screen([id])).remaining).toEqual([id]);
  });

  it('files a shop word only with the header of a campaign', async () => {
    const paper = await arrive({ subject: 'La nouvelle collection du musée' });
    const shop = await arrive({ subject: 'La nouvelle collection', headers: 'X-Campaign-Id: 12\r\n\r\n' });
    expect((await screen([paper, shop])).remaining).toEqual([paper]);
  });

  it('alerts for an important sender, and leaves the mail when its new place would not be known', async () => {
    await q(`UPDATE users SET preferences = '{"notifyVips":["news@shop.example"]}' WHERE id = $1`, [userId]);
    const first = await arrive();
    expect((await screen([first])).notify).toEqual([{ id: first, folder: 'Promotions' }]);
    capabilities = ['MOVE'];
    connect();
    const second = await arrive();
    expect((await screen([second])).remaining).toEqual([second]);
  });

  it('never files again a mail that was taken out, by any application and after a restart', async () => {
    const id = await arrive({ messageId: '<again@shop.example>' });
    await screen([id]);
    // another application moves it back: a new UID, a new row, and the old one gone
    await q('DELETE FROM messages WHERE id = $1', [id]);
    boxes.Promotions = [];
    for (let i = 0; i < 3; i++) {
      const back = await arrive({ messageId: '<again@shop.example>' });
      expect((await screen([back])).remaining).toEqual([back]);
      await q('DELETE FROM messages WHERE id = $1', [back]);
    }
    expect(moves()).toBe(1);
    expect(await memory()).toEqual(['returned']);
  });

  it('never files a mail another application had put in the folder and took out', async () => {
    await q(
      `INSERT INTO messages (account_id, folder, uid, message_id, date) VALUES ($1, 'Promotions', 7, '<hand@x>', now())`,
      [accountId],
    );
    await rememberFolder(db, accountId, 'Promotions');
    await rememberFolder(db, accountId, 'Shops');
    await q('DELETE FROM messages WHERE account_id = $1', [accountId]);
    const back = await arrive({ messageId: '<hand@x>' });
    expect((await screen([back])).remaining).toEqual([back]);
  });

  it('files only new mail: neither from before the activation, nor old, nor a second copy', async () => {
    await mode('on', 'Promotions', "now() - interval '1 hour'");
    const before = await arrive({ date: new Date(Date.now() - 2 * 3_600_000) });
    await mode('on', 'Promotions', "now() - interval '1 year'");
    const old = await arrive({ date: new Date(Date.now() - 8 * 86_400_000) });
    await q(
      `INSERT INTO messages (account_id, folder, uid, message_id, date) VALUES ($1, 'Shops', 9, '<copy@x>', now())`,
      [accountId],
    );
    const copy = await arrive({ messageId: '<copy@x>' });
    await mode('on', 'Promotions', "now() - interval '1 hour'");
    expect((await screen([before, copy])).remaining).toEqual([before, copy]);
    await mode('on', 'Promotions', "now() - interval '1 year'");
    expect((await screen([old])).remaining).toEqual([old]);
  });

  it('trial mode notes what would be filed and moves nothing', async () => {
    await mode('trial', null);
    const advert = await arrive();
    const pdf = await arrive({ structure: { type: 'application/pdf' } });
    expect((await screen([advert, pdf])).remaining).toEqual([advert, pdf]);
    expect(moves()).toBe(0);
    expect(await memory()).toEqual(['trial']);
  });

  it('files nothing on a server without MOVE: a copy cut short would leave the mail twice', async () => {
    capabilities = ['UIDPLUS'];
    connect();
    const id = await arrive();
    expect((await screen([id])).remaining).toEqual([id]);
    expect(server.calls.some((c) => ['messageMove', 'messageCopy', 'messageDelete'].includes(c.name))).toBe(
      false,
    );
    expect(await memory()).toEqual([]);
  });

  it('keeps the mail in the inbox, announced, when the server refuses or the network is cut before the move', async () => {
    const id = await arrive();
    answers = false;
    expect((await screen([id])).remaining).toEqual([id]);
    expect(await memory()).toEqual(['failed']);
    const other = await arrive();
    cut = 'before';
    expect((await screen([other])).remaining).toEqual([other]);
    expect(onServer()).toMatchObject({ INBOX: 2, Promotions: 0 });
    expect(await Promise.all([id, other].map(folderOf))).toEqual(['INBOX', 'INBOX']);
    expect(lines.some((l) => l.includes('left in the inbox'))).toBe(true);
  });

  it('believes the server when the network is cut after the move: one copy, and one row', async () => {
    const id = await arrive();
    cut = 'after';
    const out = await screen([id]);
    expect(onServer()).toMatchObject({ INBOX: 0, Promotions: 1 });
    expect(out.remaining).toEqual([]);
    expect(await q('SELECT 1 FROM messages WHERE account_id = $1', [accountId])).toHaveLength(0);
    expect(await memory()).toEqual(['moved']);
  });

  it('leaves the mail when the server is not reached at all, or is lost between the look and the move', async () => {
    const id = await arrive();
    const down: WithClient = async () => {
      throw new Error('ECONNRESET');
    };
    expect((await screen([id], { withClient: down })).remaining).toEqual([id]);
    let calls = 0;
    const second: WithClient = async (_a, fn) => {
      if (++calls > 1) throw new Error('ECONNRESET');
      return fn(server.client);
    };
    expect((await screen([id], { withClient: second })).remaining).toEqual([id]);
    // the line of the unfinished move stays: a later run does not try again by itself
    expect(await memory()).toEqual(['moving']);
    expect((await screen([id])).remaining).toEqual([id]);
    expect(moves()).toBe(0);
  });

  it('two runs at once move each mail once', async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, () => arrive()));
    const screened = {
      status: 'ran' as const,
      skipped: [],
      remaining: ids,
      muted: [],
      notify: [],
      plans: new Map(),
    };
    await Promise.all([1, 2, 3].map(() => screenPromotions(deps(), accountId, screened)));
    expect(onServer()).toMatchObject({ INBOX: 0, Promotions: 12 });
    expect(moves()).toBeLessThanOrEqual(3);
    expect(
      await q("SELECT 1 FROM messages WHERE account_id = $1 AND folder = 'Promotions'", [accountId]),
    ).toHaveLength(12);
    const claims = await Promise.all(
      [1, 2, 3, 4].map(() => claimMoves(db, accountId, ['<one@x>', '<two@x>'])),
    );
    expect(claims.reduce((n, c) => n + c.size, 0)).toBe(2);
  });

  it('does nothing when the rules did not run, or when the folder is gone or left out of the sync', async () => {
    const id = await arrive();
    const screened = {
      status: 'not_run' as const,
      skipped: [],
      remaining: [id],
      muted: [],
      notify: [],
      plans: new Map(),
    };
    expect(await screenPromotions(deps(), accountId, screened)).toBe(screened);
    await q(`INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'Promotions')`, [accountId]);
    expect((await screen([id])).remaining).toEqual([id]);
    await q(`DELETE FROM folder_sync_exclusions WHERE account_id = $1`, [accountId]);
    await q(`DELETE FROM folders WHERE account_id = $1 AND path = 'Promotions'`, [accountId]);
    expect((await screen([id])).remaining).toEqual([id]);
    expect(moves()).toBe(0);
  });

  it('keeps the setting, the senders and the memory of two people apart', async () => {
    const [other] = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `promo-b-${Date.now()}`,
    ]);
    await q(
      `INSERT INTO promotion_senders (user_id, address, place) VALUES ($1, 'news@shop.example', 'inbox')`,
      [other.id],
    );
    const [theirs] = await q(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'b', 'b@lab.test') RETURNING id`,
      [other.id],
    );
    await q(
      `INSERT INTO promotion_moves (account_id, message_id, state) VALUES ($1, '<shared@x>', 'returned')`,
      [theirs.id],
    );
    const id = await arrive({ messageId: '<shared@x>' });
    expect((await screen([id])).remaining).toEqual([]);
    expect((await promotionsAccount(db, theirs.id, false))?.mode).toBe('off');
    await q('DELETE FROM users WHERE id = $1', [other.id]);
  });

  it('forgets a mail only after it has been in no folder for months', async () => {
    const id = await arrive();
    await screen([id]);
    await pruneMoves(db);
    await q('DELETE FROM messages WHERE id = $1', [id]);
    await pruneMoves(db);
    expect(await memory()).toEqual(['moved']);
    await q(
      `UPDATE promotion_moves SET missing_since = now() - interval '${FORGET_AFTER_DAYS + 1} days' WHERE account_id = $1`,
      [accountId],
    );
    await pruneMoves(db);
    expect(await memory()).toEqual([]);
  });

  it('asked for the recent mail: starred, pinned and answered mail stays, a failed move is offered again last', async () => {
    const starred = await arrive({ columns: { is_starred: true } });
    const answered = await arrive({ columns: { flags: '["\\\\Answered"]' } });
    const failed = await arrive({ messageId: '<f@x>', date: new Date(Date.now() - 86_400_000) });
    const plain = await arrive();
    await q(`INSERT INTO promotion_moves (account_id, message_id, state) VALUES ($1, '<f@x>', 'failed')`, [
      accountId,
    ]);
    const account = await promotionsAccount(db, accountId, false);
    if (!account) throw new Error('no account');
    const { candidates } = await promotionCandidates(db, account, {
      since: new Date(Date.now() - 30 * 86_400_000),
    });
    expect(candidates.map((c) => c.id)).toEqual([plain, failed]);
    expect(candidates.map((c) => c.id)).not.toContain(starred);
    expect(candidates.map((c) => c.id)).not.toContain(answered);
    expect(await promotionEvidence(withClient, accountId, [])).toMatchObject({ canMove: true });
  });
});
