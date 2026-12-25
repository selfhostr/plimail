// One idempotency key, two contents (specs/api/mail-send.md, "Idempotency of a send"): a retry of the same message gets
// the first answer, a corrected message is never passed off as sent. PGlite, and a real PostgreSQL when
// PLIMAIL_TEST_DATABASE_URL is set.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  accountId,
  call,
  deps,
  type J,
  json,
  kept,
  NO_ANSWER,
  REFUSED,
  run,
  send,
  settled,
  t,
  upload,
  userId,
  useSendWorld,
} from './testWorld.ts';

useSendWorld();

const said = async (r: Response) => [r.status, (await json(r)).code];
const CHANGED = [409, 'send_changed'];
const texts = () => deps.smtp.sent.map((s) => s.mail.text);

describe('a message sent again with the same key', () => {
  it('gets the first answer when it is the same, and is told when it is not', async () => {
    const key = randomUUID();
    const first = await json(await send([], { body: 'at noon' }, key));
    const again = await send([], { body: 'at noon', draft: { uid: 99, folder: 'Drafts', accountId } }, key);
    expect([again.status, await again.json()]).toEqual([200, first]);
    const corrected = await send([], { body: 'at one' }, key);
    expect(corrected.status).toBe(409);
    expect(await json(corrected)).toEqual({
      code: 'send_changed',
      error: expect.stringMatching(/may already have been sent.*Sent folder/),
    });
    expect(texts()).toEqual(['at noon']);
    // as a new message it goes
    expect((await send([], { body: 'at one' }, randomUUID())).status).toBe(200);
    expect(texts()).toEqual(['at noon', 'at one']);
  });

  it('is the same with its files freed, uploaded again under other ids, or some of each', async () => {
    const [a, b] = [await upload('a.txt'), await upload('b.txt')];
    const key = randomUUID();
    const first = await json(await send([a, b], {}, key));
    expect(await kept()).toEqual([]);
    const a2 = await upload('a.txt');
    const b2 = await upload('b.txt');
    for (const files of [
      [a, b],
      [b, a],
      [a2, b2],
      [a, b2],
    ]) {
      const res = await send(files, {}, key);
      expect([res.status, await res.json()]).toEqual([200, first]);
    }
    const other = await upload('c.txt');
    for (const files of [[a], [a2], [a, b, other], [a2, b2, other], []])
      expect(await said(await send(files, {}, key))).toEqual(CHANGED);
    expect(await said(await send([a, b], { subject: 'Other' }, key))).toEqual(CHANGED);
    // a file nobody knows is still that
    expect((await send([a, b, randomUUID()], {}, key)).status).toBe(404);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('is answered as before under a key kept without what it said', async () => {
    const key = randomUUID();
    await send([], { body: 'at noon' }, key);
    await t.pool.query('UPDATE send_idempotency SET content = NULL WHERE user_id = $1', [userId]);
    expect((await send([], { body: 'at one' }, key)).status).toBe(200);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('is answered as before when it is encrypted, whose bytes differ at each try', async () => {
    const armored = (n: string) => ({
      body: '',
      pgp: { encrypted: `-----BEGIN PGP MESSAGE-----\n\n${n}\n-----END PGP MESSAGE-----` },
    });
    const key = randomUUID();
    expect((await send([], armored('AAAA'), key)).status).toBe(200);
    expect((await send([], armored('BBBB'), key)).status).toBe(200);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('is told while the first is held, and goes once that one is undone', async () => {
    const key = randomUUID();
    const held = await json(await send([], { body: 'at noon', undoSeconds: 30 }, key));
    expect((await json(await send([], { body: 'at noon', undoSeconds: 30 }, key))).pendingId).toBe(
      held.pendingId,
    );
    expect(await said(await send([], { body: 'at one', undoSeconds: 30 }, key))).toEqual(CHANGED);
    await call('POST', `/api/mail/send/${held.pendingId}/cancel`, {});
    const next = await json(await send([], { body: 'at one', undoSeconds: 30 }, key));
    await call('POST', `/api/mail/send/${next.pendingId}/now`, {});
    expect((await settled(next.pendingId)).status).toBe('sent');
    expect(await said(await send([], { body: 'at two', undoSeconds: 30 }, key))).toEqual(CHANGED);
    expect(texts()).toEqual(['at one']);
  });

  it('goes when the first was refused, and is told when nobody knows whether that one left', async () => {
    const key = randomUUID();
    deps.smtp.failWith = REFUSED;
    await send([], { body: 'at noon' }, key);
    deps.smtp.failWith = NO_ANSWER;
    expect((await json(await send([], { body: 'at one' }, key))).code).toBe('check_sent');
    deps.smtp.failWith = null;
    expect(await said(await send([], { body: 'at one' }, key))).toEqual([409, 'check_sent']);
    expect(await said(await send([], { body: 'at two' }, key))).toEqual(CHANGED);
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('crossing its correction, sends one of the two and never says that the other went', async () => {
    for (let i = 0; i < 7; i++) {
      const before = deps.smtp.sent.length;
      const key = randomUUID();
      const bodies = ['old', 'new', 'old', 'new'];
      const answers = await Promise.all(bodies.map((body) => send([], { body }, key)));
      expect(deps.smtp.sent.length - before).toBe(1);
      const went = texts().at(-1);
      for (const [n, res] of answers.entries()) {
        const [status, code] = await said(res);
        if (bodies[n] !== went) expect([status, code]).toEqual(CHANGED);
        else expect([200, 409]).toContain(status);
        if (bodies[n] === went) expect(code).toBeUndefined();
      }
    }
  });
});

describe('a send that failed', () => {
  it('says when nothing went, in the same words, apart from one that may have gone', async () => {
    deps.smtp.failWith = REFUSED;
    const key = randomUUID();
    const refused = await send([], {}, key);
    expect([refused.status, await refused.json()]).toEqual([
      500,
      { error: 'Failed to send message. Please try again.', code: 'not_sent' },
    ]);
    deps.smtp.failWith = NO_ANSWER;
    expect(await said(await send([], {}, key))).toEqual([500, 'check_sent']);
    deps.smtp.failWith = new Error('Invalid login: 535 5.7.139 SmtpClientAuthentication is disabled');
    expect(await said(await send([], {}, randomUUID()))).toEqual([500, 'smtp_auth_disabled']);
  });

  it('says so too when a forwarded file cannot be read, sent now or later', async () => {
    const { rows } = await t.pool.query(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, attachments)
       VALUES ($1, 77, 'INBOX', '<fw@x>', 'Old', $2) RETURNING id`,
      [accountId, JSON.stringify([{ partId: '2', part: '2', filename: 'a.txt', size: 4 }])],
    );
    const forwardedAttachments = [{ messageId: rows[0].id, part: '2' }];
    Object.assign(deps.engine, { fetchParts: async () => Promise.reject(new Error('gone')) });
    expect(await said(await send([], { forwardedAttachments }, randomUUID()))).toEqual([502, 'not_sent']);
    const later = await call('POST', '/api/mail/scheduled', {
      accountId,
      to: ['x@example.test'],
      clientKey: randomUUID(),
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      forwardedAttachments,
    });
    expect(await said(later)).toEqual([502, 'not_sent']);
  });
});

describe('a message scheduled again with the same key', () => {
  const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const create = (clientKey: string, extra: J = {}) =>
    call('POST', '/api/mail/scheduled', {
      accountId,
      to: ['x@example.test'],
      subject: 'Later',
      body: 'at noon',
      clientKey,
      sendAt: at(1),
      ...extra,
    });

  it('gets the first answer when it is the same, at another minute too, and is told when it is not', async () => {
    const key = randomUUID();
    const file = await upload();
    const first = await json(await create(key, { uploadedAttachments: [file] }));
    const same = { uploadedAttachments: [await upload()], sendAt: at(1.02) };
    expect(await json(await create(key, same))).toMatchObject({ id: first.id, sendAt: first.sendAt });
    expect(await said(await create(key, { ...same, body: 'at one' }))).toEqual(CHANGED);
    expect(await run(first.id)).toBe('sent');
    await expect.poll(kept).toHaveLength(1);
    expect(await json(await create(key, { uploadedAttachments: [file] }))).toMatchObject({ id: first.id });
    expect(await said(await create(key, { uploadedAttachments: [file], body: 'at one' }))).toEqual(CHANGED);
    expect(await said(await create(key))).toEqual(CHANGED);
    expect(texts()).toEqual(['at noon']);
  });

  it('is scheduled when the first was deleted or refused, and is told when that one may have left', async () => {
    const key = randomUUID();
    const first = await json(await create(key));
    expect((await call('POST', `/api/mail/scheduled/${first.id}/cancel`, {})).status).toBe(200);
    expect((await create(key)).status).toBe(200);
    const second = await create(key, { body: 'at one' });
    expect(second.status).toBe(201);
    deps.smtp.failWith = REFUSED;
    expect(await run((await json(second)).id)).toBe('failed');
    const third = await create(key, { body: 'at two' });
    expect(third.status).toBe(201);
    deps.smtp.failWith = NO_ANSWER;
    expect(await run((await json(third)).id)).toBe('uncertain');
    expect(await said(await create(key, { body: 'at three' }))).toEqual(CHANGED);
  });

  it('is answered as before under a key kept without what it said', async () => {
    const key = randomUUID();
    const first = await json(await create(key));
    await t.pool.query('UPDATE scheduled_messages SET content = NULL WHERE id = $1', [first.id]);
    expect(await json(await create(key, { body: 'at one' }))).toMatchObject({ id: first.id });
  });

  it('crossing its correction, keeps one of the two and tells the other', async () => {
    for (let i = 0; i < 5; i++) {
      const key = randomUUID();
      const answers = await Promise.all(['old', 'new', 'old', 'new'].map((body) => create(key, { body })));
      const seen = await Promise.all(answers.map(said));
      expect(seen.filter(([status]) => status === 201)).toHaveLength(1);
      const won = answers.findIndex((r) => r.status === 201);
      for (const [n, s] of seen.entries()) if (n % 2 !== won % 2) expect(s).toEqual(CHANGED);
      const { rows } = await t.pool.query(
        'SELECT count(*)::int AS n FROM scheduled_messages WHERE client_key = $1',
        [key],
      );
      expect(rows[0].n).toBe(1);
    }
  });
});
