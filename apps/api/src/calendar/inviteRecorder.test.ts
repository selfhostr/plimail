import { storeBody } from '@plimail/mime';
import { afterEach, describe, expect, it } from 'vitest';
import { engineInvitePartReader } from '../mail/inviteParts.ts';
import { catchUpInvites, createInviteRecorder, selectInviteParts } from './inviteRecorder.ts';
import { createKit, ics, type Kit } from './testKit.ts';

let kit: Kit;
afterEach(async () => {
  await kit?.close();
});

const enc = (s: string) => new TextEncoder().encode(s);
const FOLDER = 'INBOX';

/** Soon, so the invitation is neither over nor older than the lookback. */
const soon = (days = 3) => new Date(Date.now() + days * 86400000);
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

async function setup() {
  kit = await createKit();
  // Read the parts through the engine, as production does.
  const reader = engineInvitePartReader(kit.deps.engine);
  kit.deps.calendar.parts.fetchParts = (ref, parts) => reader.fetchParts(ref, parts);
  const acc = await kit.pg.db
    .insertInto('email_accounts')
    .values({
      user_id: kit.userId,
      name: 'Ann',
      email_address: 'ann@example.org',
      imap_host: 'imap.example.org',
      smtp_host: 'smtp.example.org',
      auth_user: 'ann',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return acc.id;
}

async function seedMail(
  accountId: string,
  opts: {
    ical: string;
    partId?: string;
    attachments?: unknown;
    raw?: string;
    date?: Date;
    messageId?: string | null;
  },
) {
  const partId = opts.partId ?? '1.2';
  const messageId =
    opts.messageId === undefined ? `<m${Math.random().toString(36).slice(2)}@example.org>` : opts.messageId;
  const uid = kit.deps.engine.seed(accountId, FOLDER, {
    messageId,
    raw: opts.raw ? enc(opts.raw) : undefined,
    parts: { [partId]: { content: enc(opts.ical), contentType: 'text/calendar' } },
  });
  const row = await kit.pg.db
    .insertInto('messages')
    .values({
      account_id: accountId,
      uid: String(uid),
      folder: FOLDER,
      message_id: messageId,
      subject: 'Invitation',
      date: opts.date ?? new Date(),
      is_deleted: false,
      ...(opts.attachments ? { attachments: JSON.stringify(opts.attachments) as never } : {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { uid, rowId: row.id, ref: kit.deps.engine.ref(accountId, FOLDER, uid), messageId };
}

const invite = (method: string, uid = 'meet-1') =>
  ics({
    uid,
    method,
    summary: 'Planning',
    start: stamp(soon()),
    end: stamp(new Date(soon().getTime() + 3600000)),
    organizer: 'boss@example.org',
    attendees: [{ email: 'ann@example.org', partstat: 'NEEDS-ACTION' }],
  });

const list = async () =>
  (
    (await (await kit.call('GET', '/api/calendar/invitations')).json()) as {
      invitations: Array<{ uid: string }>;
    }
  ).invitations;
const hookFor = () =>
  createInviteRecorder({ mailInvites: kit.runtime().mailInvites, log: kit.deps.log as never });

describe('selectInviteParts', () => {
  it('drops oversized and malformed parts and keeps at most two', () => {
    const parts = selectInviteParts([
      { partId: '1', size: 300 * 1024 },
      { partId: 'x.y' },
      { partId: '2', method: 'request' },
      { partId: '2' },
      { partId: '3', charset: 'ISO-8859-1' },
      { partId: '4' },
    ]);
    expect(parts.map((p) => p.part)).toEqual(['2', '3']);
    expect(parts[0]?.method).toBe('REQUEST');
    expect(parts[1]?.charset).toBe('iso-8859-1');
  });
});

describe('invite recorder hook', () => {
  it("records the message where its ref says, not under the event's folder (a rule filed it away)", async () => {
    const recorded: unknown[][] = [];
    const hook = createInviteRecorder({
      mailInvites: { recordInviteParts: async (...args) => void recorded.push(args) },
      log: { warn: () => {} },
    });
    await hook({
      accountId: 'acc',
      folder: 'INBOX',
      messages: [
        {
          rowId: 'row-1',
          ref: { accountId: 'acc', folder: 'Meetings', uid: 7, uidValidity: 3, messageId: '<m@x>' },
          calendarParts: [{ partId: '2', method: 'REQUEST' }],
        },
      ],
    });
    expect(recorded).toEqual([
      [
        'acc',
        'Meetings',
        7,
        [{ part: '2', type: 'text/calendar', encoding: '7bit', charset: 'utf-8', method: 'REQUEST' }],
      ],
    ]);
  });

  it('records a REQUEST, lists it, and answers it', async () => {
    const acc = await setup();
    const m = await seedMail(acc, { ical: invite('REQUEST') });
    await hookFor()({
      accountId: acc,
      folder: FOLDER,
      messages: [{ rowId: m.rowId, ref: m.ref, calendarParts: [{ partId: '1.2', method: 'REQUEST' }] }],
    });
    const invs = await list();
    expect(invs).toHaveLength(1);
    expect(invs[0]).toMatchObject({ uid: 'meet-1', source: 'mail' });
    const res = await kit.call('POST', '/api/calendar/invitations/reply', {
      uid: 'meet-1',
      status: 'ACCEPTED',
    });
    expect(res.status).toBe(200);
    const sent = kit.deps.calendar.sent.at(-1);
    expect(sent?.to).toEqual(['boss@example.org']);
    expect(sent?.icalEvent.method).toBe('REPLY');
    expect(sent?.icalEvent.content).toContain('PARTSTAT=ACCEPTED');
  });

  it('records CANCEL and REPLY objects as rows too', async () => {
    const acc = await setup();
    const c = await seedMail(acc, { ical: invite('CANCEL', 'gone-1') });
    const r = await seedMail(acc, { ical: invite('REPLY', 'reply-1') });
    const hook = hookFor();
    await hook({
      accountId: acc,
      folder: FOLDER,
      messages: [
        { rowId: c.rowId, ref: c.ref, calendarParts: [{ partId: '1.2', method: 'CANCEL' }] },
        { rowId: r.rowId, ref: r.ref, calendarParts: [{ partId: '1.2', method: 'REPLY' }] },
      ],
    });
    await list(); // reads the pending objects
    const rows = await kit.pg.db
      .selectFrom('mail_invites')
      .select(['method', 'uid'])
      .orderBy('uid')
      .execute();
    expect(rows).toEqual([
      { method: 'CANCEL', uid: 'gone-1' },
      { method: 'REPLY', uid: 'reply-1' },
    ]);
  });

  it('is idempotent: a second event for the same message keeps the row', async () => {
    const acc = await setup();
    const m = await seedMail(acc, { ical: invite('REQUEST') });
    const event = {
      accountId: acc,
      folder: FOLDER,
      messages: [{ rowId: m.rowId, ref: m.ref, calendarParts: [{ partId: '1.2' }] }],
    };
    const hook = hookFor();
    await hook(event);
    await list();
    await hook(event);
    expect(await kit.pg.db.selectFrom('mail_invites').select('message_id').execute()).toHaveLength(1);
    expect(await list()).toHaveLength(1);
  });

  it('ignores a part that is too big and never rejects', async () => {
    const acc = await setup();
    const m = await seedMail(acc, { ical: invite('REQUEST') });
    const hook = hookFor();
    await hook({
      accountId: acc,
      folder: FOLDER,
      messages: [{ rowId: m.rowId, ref: m.ref, calendarParts: [{ partId: '1.2', size: 1_000_000 }] }],
    });
    expect(await kit.pg.db.selectFrom('mail_invites').select('message_id').execute()).toHaveLength(0);
    const failing = createInviteRecorder({
      mailInvites: {
        recordInviteParts: async () => {
          throw new Error('db down');
        },
      },
      log: { warn: () => {} },
    });
    await expect(
      failing({
        accountId: acc,
        folder: FOLDER,
        messages: [{ rowId: m.rowId, ref: m.ref, calendarParts: [{ partId: '1' }] }],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('catch-up', () => {
  const deps = () => ({
    db: kit.pg.db,
    engine: kit.deps.engine,
    mailInvites: kit.runtime().mailInvites,
    log: kit.deps.log as never,
  });
  const rawInvite = (ical: string) =>
    [
      'From: boss@example.org',
      'To: ann@example.org',
      'Subject: Invitation',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary=b',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'Join us',
      '--b',
      'Content-Type: text/calendar; method=REQUEST; charset=utf-8',
      '',
      ical,
      '--b--',
      '',
    ].join('\r\n');

  it('records invitations of a stored attachments array and of raw mail, once', async () => {
    const acc = await setup();
    await seedMail(acc, {
      ical: invite('REQUEST', 'stored-1'),
      partId: '2',
      attachments: [{ part: '2', type: 'text/calendar', filename: 'invite.ics', size: 900 }],
    });
    await seedMail(acc, {
      ical: invite('REQUEST', 'raw-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'raw-1')),
    });
    await seedMail(acc, { ical: '', raw: 'Subject: hello\r\n\r\nplain\r\n' });
    await seedMail(acc, {
      ical: invite('REQUEST', 'old-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'old-1')),
      date: new Date(Date.now() - 90 * 86400000),
    });

    const first = await catchUpInvites(deps());
    expect(first).toEqual({ recorded: 2, probed: 2, failed: 0 });
    expect((await list()).map((i) => i.uid).sort()).toEqual(['raw-1', 'stored-1']);

    const raws = kit.deps.engine.calls.filter((c) => c.method === 'fetchRaw').length;
    const second = await catchUpInvites(deps());
    expect(second).toEqual({ recorded: 0, probed: 0, failed: 0 });
    expect(kit.deps.engine.calls.filter((c) => c.method === 'fetchRaw').length).toBe(raws);
  });

  it('does not fetch a message whose known size is over 2 MB, and marks it as read', async () => {
    const acc = await setup();
    const big = await seedMail(acc, {
      ical: invite('REQUEST', 'big-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'big-1')),
      attachments: [{ part: '3', type: 'application/zip', filename: 'big.zip', size: 3 * 1024 * 1024 }],
    });
    const small = await seedMail(acc, {
      ical: invite('REQUEST', 'small-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'small-1')),
    });
    expect(await catchUpInvites(deps())).toEqual({ recorded: 1, probed: 1, failed: 0 });
    const fetched = kit.deps.engine.calls.filter((c) => c.method === 'fetchRaw');
    expect(fetched).toHaveLength(1);
    expect((fetched[0]!.args[0] as { uid: number }).uid).toBe(small.uid);
    expect(
      await kit.pg.db
        .selectFrom('mail_invites')
        .select('message_id')
        .where('message_id', '=', big.rowId)
        .execute(),
    ).toHaveLength(1);
    expect((await list()).map((i) => i.uid)).toEqual(['small-1']);
  });

  it('counts the size of a body in bytes, not characters', async () => {
    const acc = await setup();
    const wide = await seedMail(acc, {
      ical: invite('REQUEST', 'wide-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'wide-1')),
    });
    // 2 000 000 characters, 4 000 000 bytes: over the 2 MB limit only when counted in bytes
    await kit.pg.db
      .updateTable('messages')
      .set({ body_text: 'é'.repeat(1_000_000), body_html: 'é'.repeat(1_000_000) })
      .where('id', '=', wide.rowId)
      .execute();
    expect(await catchUpInvites(deps())).toEqual({ recorded: 0, probed: 0, failed: 0 });
    expect(kit.deps.engine.calls.filter((c) => c.method === 'fetchRaw')).toHaveLength(0);
  });

  it('counts the images kept apart from the body', async () => {
    const acc = await setup();
    const heavy = await seedMail(acc, {
      ical: invite('REQUEST', 'heavy-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'heavy-1')),
    });
    const image = Buffer.alloc(2_000_000, 'image').toString('base64');
    await storeBody(kit.pg.db, heavy.rowId, { html: `<img src="data:image/png;base64,${image}">` });
    expect(await catchUpInvites(deps())).toEqual({ recorded: 0, probed: 0, failed: 0 });
    expect(kit.deps.engine.calls.filter((c) => c.method === 'fetchRaw')).toHaveLength(0);
  });

  it('leaves a message the engine cannot read for the next run', async () => {
    const acc = await setup();
    const m = await seedMail(acc, { ical: invite('REQUEST') });
    // The server has no such message any more: the read fails.
    await kit.pg.db.updateTable('messages').set({ uid: '999' }).where('id', '=', m.rowId).execute();
    expect((await catchUpInvites(deps())).failed).toBe(1);
    expect(
      await kit.pg.db
        .selectFrom('mail_invites')
        .select('message_id')
        .where('message_id', '=', m.rowId)
        .execute(),
    ).toHaveLength(0);
  });

  it('names a message without a Message-ID by its folder UIDVALIDITY, for the probe and the part read', async () => {
    // The real engine refuses a ref with no Message-ID and no UIDVALIDITY (`unprovable`): on the preview,
    // every such message failed the catch-up at every start.
    const acc = await setup();
    const m = await seedMail(acc, {
      ical: invite('REQUEST', 'no-id-1'),
      partId: '2',
      raw: rawInvite(invite('REQUEST', 'no-id-1')),
      messageId: null,
    });
    const uidValidity = m.ref.uidValidity;
    expect(uidValidity).toBeTypeOf('number');
    await kit.pg.db
      .insertInto('folders')
      .values({ account_id: acc, name: FOLDER, path: FOLDER, uid_validity: String(uidValidity) } as never)
      .execute();

    expect(await catchUpInvites(deps())).toEqual({ recorded: 1, probed: 1, failed: 0 });
    const probe = kit.deps.engine.calls.find((c) => c.method === 'fetchRaw');
    expect(probe?.args[0]).toEqual({
      accountId: acc,
      folder: FOLDER,
      uid: m.uid,
      uidValidity,
      messageId: null,
    });

    expect((await list()).map((i) => i.uid)).toEqual(['no-id-1']);
    const read = kit.deps.engine.calls.find((c) => c.method === 'fetchParts');
    expect(read?.args[0]).toMatchObject({ uid: m.uid, uidValidity, messageId: null });
  });
});
