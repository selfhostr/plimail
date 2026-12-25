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

  it('is told when a picture of its text is another one or gone, not when it is written in another form', async () => {
    const { rows } = await t.pool.query(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject) VALUES ($1, 78, 'INBOX', '<p@x>', 'Old')
       RETURNING id`,
      [accountId],
    );
    // a whole PNG of one pixel, then a byte that tells two of them apart
    const png = (n: number) =>
      Buffer.from(
        `89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b550000000a49444154789c636000000002000148afa4710000000049454e44ae4260820${n}`,
        'hex',
      );
    let reads = 0;
    Object.assign(deps.engine, {
      fetchParts: async () => {
        reads++;
        return [{ partId: '2', contentType: 'image/png', filename: 'p.png', data: png(1) }];
      },
    });
    const text = (src: string) => ({ bodyIsHtml: true, body: `<p>see <img src="${src}"> &amp; tell</p>` });
    const data = (n: number) => text(`data:image/png;base64,${png(n).toString('base64')}`);
    const cid = {
      ...text('cid:p@x'),
      forwardedAttachments: [{ messageId: rows[0].id, part: '2', contentId: 'p@x' }],
    };
    for (const first of [data(1), cid]) {
      const key = randomUUID();
      expect((await send([], first, key)).status).toBe(200);
      const read = reads;
      for (const same of [data(1), cid, text('cid:unknown')])
        expect((await send([], same, key)).status).toBe(200);
      for (const other of [data(2), { bodyIsHtml: true, body: '<p>see &amp; tell</p>' }])
        expect(await said(await send([], other, key))).toEqual(CHANGED);
      expect(reads).toBe(read);
    }
    expect(deps.smtp.sent).toHaveLength(2);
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

  /** A forwarded file: the preparation of the send waits for it, `read` ends the wait. */
  const slowly = async () => {
    const { rows } = await t.pool.query(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, attachments)
       VALUES ($1, 77, 'INBOX', '<fw@x>', 'Old', $2) RETURNING id`,
      [accountId, JSON.stringify([{ partId: '2', part: '2', filename: 'a.txt', size: 4 }])],
    );
    const asked: Array<(ok: boolean) => void> = [];
    Object.assign(deps.engine, {
      fetchParts: () =>
        new Promise((res, rej) =>
          asked.push((ok) =>
            ok
              ? res([
                  { partId: '2', contentType: 'text/plain', filename: 'a.txt', data: Buffer.from('part') },
                ])
              : rej(new Error('gone')),
          ),
        ),
    });
    const read = async (n: number, ok: boolean) => {
      await expect.poll(() => asked.length).toBeGreaterThan(n);
      asked[n]?.(ok);
    };
    return { extra: { forwardedAttachments: [{ messageId: rows[0].id, part: '2' }] }, asked, read };
  };

  it('says nothing of the kind when it failed while it was prepared: another try with its key may go', async () => {
    const { extra, asked, read } = await slowly();
    const key = randomUUID();
    const one = send([], extra, key);
    await expect.poll(() => asked.length).toBe(1);
    const two = send([], extra, key);
    await read(1, false);
    const failed = await two;
    expect([failed.status, await failed.json()]).toEqual([
      502,
      { error: 'Could not fetch attachment: a.txt' },
    ]);
    await read(0, true);
    expect((await one).status).toBe(200);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('says nothing of the kind when it was refused while another try with its key was prepared', async () => {
    const { extra, asked, read } = await slowly();
    const key = randomUUID();
    const one = send([], extra, key);
    await expect.poll(() => asked.length).toBe(1);
    deps.smtp.failWith = REFUSED;
    expect(await said(await send([], {}, key))).toEqual([500, undefined]);
    deps.smtp.failWith = null;
    await read(0, true);
    expect((await one).status).toBe(200);
    // that one over, a refusal under another key is sure again
    deps.smtp.failWith = REFUSED;
    expect(await said(await send([], {}, randomUUID()))).toEqual([500, 'not_sent']);
  });

  it('says nothing of the kind under a key whose first try was never settled, however often it is refused', async () => {
    const { extra, read } = await slowly();
    const key = randomUUID();
    // the server stopped while it sent: the mark is all there is, and it lapsed
    await t.pool.query(
      "INSERT INTO send_idempotency (user_id, key, value, expires_at) VALUES ($1, $2, NULL, NOW() - interval '1 minute')",
      [userId, key],
    );
    const prepared = send([], extra, key);
    await read(0, false);
    expect(await said(await prepared)).toEqual([502, undefined]);
    deps.smtp.failWith = REFUSED;
    for (let i = 0; i < 2; i++) expect(await said(await send([], {}, key))).toEqual([500, undefined]);
    // held and undone in between
    const held = await json(await send([], { undoSeconds: 30 }, key));
    await call('POST', `/api/mail/send/${held.pendingId}/cancel`, {});
    // and an answer to another message, which prunes old keys
    deps.smtp.failWith = null;
    expect((await send([], {}, randomUUID())).status).toBe(200);
    deps.smtp.failWith = REFUSED;
    expect(await said(await send([], {}, key))).toEqual([500, undefined]);
    deps.smtp.failWith = null;
    expect((await send([], {}, key)).status).toBe(200);
  });

  it('never says it while tries that cross send the message', async () => {
    for (let i = 0; i < 6; i++) {
      const before = deps.smtp.sent.length;
      let left = 2;
      const connect = deps.smtp.connect;
      deps.send.smtp = async (account) => {
        const go = await connect(account);
        return async (mail, options) => {
          await new Promise((r) => setTimeout(r, Math.random() * 5));
          if (left-- > 0) throw REFUSED;
          return go(mail, options);
        };
      };
      const key = randomUUID();
      const seen: unknown[][] = [];
      await Promise.all(
        Array.from({ length: 4 }, async () => seen.push(await said(await send([], {}, key)))),
      );
      if (deps.smtp.sent.length > before) expect(seen.filter(([, code]) => code === 'not_sent')).toEqual([]);
      deps.send.smtp = connect;
    }
  });

  it('says nothing of the kind for a scheduled one', async () => {
    const { extra, read } = await slowly();
    const later = call('POST', '/api/mail/scheduled', {
      accountId,
      to: ['x@example.test'],
      clientKey: randomUUID(),
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      ...extra,
    });
    await read(0, false);
    expect(await said(await later)).toEqual([502, undefined]);
  });
});

describe('a message scheduled again with the same key', () => {
  const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const soon = at(1);
  const create = (clientKey: string, extra: J = {}) =>
    call('POST', '/api/mail/scheduled', {
      accountId,
      to: ['x@example.test'],
      subject: 'Later',
      body: 'at noon',
      clientKey,
      sendAt: soon,
      ...extra,
    });

  it('gets the first answer when it is the same, and is told when its text or its time is not', async () => {
    const key = randomUUID();
    const file = await upload();
    const first = await json(await create(key, { uploadedAttachments: [file] }));
    const same = { uploadedAttachments: [await upload()], sendAt: first.sendAt };
    expect(await json(await create(key, same))).toMatchObject({ id: first.id, sendAt: first.sendAt });
    expect(await said(await create(key, { ...same, body: 'at one' }))).toEqual(CHANGED);
    expect(await said(await create(key, { ...same, sendAt: at(2) }))).toEqual(CHANGED);
    expect(await run(first.id)).toBe('sent');
    await expect.poll(kept).toHaveLength(1);
    expect(await json(await create(key, { uploadedAttachments: [file] }))).toMatchObject({ id: first.id });
    expect(await said(await create(key, { uploadedAttachments: [file], body: 'at one' }))).toEqual(CHANGED);
    expect(await said(await create(key))).toEqual(CHANGED);
    expect(texts()).toEqual(['at noon']);
  });

  const cancel = (id: string) => call('POST', `/api/mail/scheduled/${id}/cancel`, {});
  /** Schedules, and says which row it made; a 200 would be the first one again. */
  const anew = async (key: string, extra: J = {}) => {
    const res = await create(key, extra);
    const body = await json(res);
    expect([res.status, body.status]).toEqual([201, 'scheduled']);
    return body.id as string;
  };
  const statusOf = async (id: string) =>
    (await t.pool.query('SELECT status FROM scheduled_messages WHERE id = $1', [id])).rows[0]?.status;

  it('is scheduled when the first was deleted or refused, the same or not, and is told when that one may have left', async () => {
    const key = randomUUID();
    const file = await upload();
    const first = await anew(key, { uploadedAttachments: [file] });
    await cancel(first);
    // the very same message: never the first one's answer, which says that it is deleted
    const second = await anew(key, { uploadedAttachments: [file] });
    expect([second === first, await statusOf(first), await statusOf(second)]).toEqual([
      false,
      'cancelled',
      'scheduled',
    ]);
    expect(await json(await create(key, { uploadedAttachments: [file] }))).toMatchObject({ id: second });
    await cancel(second);
    const third = await anew(key, { body: 'at one' });
    deps.smtp.failWith = REFUSED;
    expect(await run(third)).toBe('failed');
    const fourth = await anew(key, { body: 'at one' });
    deps.smtp.failWith = NO_ANSWER;
    expect(await run(fourth)).toBe('uncertain');
    expect(await json(await create(key, { body: 'at one' }))).toMatchObject({
      id: fourth,
      status: 'uncertain',
    });
    expect(await said(await create(key, { body: 'at three' }))).toEqual(CHANGED);
    // one an older version kept without what it said
    const other = randomUUID();
    const old = await anew(other);
    await t.pool.query('UPDATE scheduled_messages SET content = NULL WHERE id = $1', [old]);
    await cancel(old);
    expect(await anew(other)).not.toBe(old);
  });

  it('again while the first is deleted, purged or sent, is there once', async () => {
    const alive = async (key: string, first: string) =>
      (
        await t.pool.query(
          "SELECT id FROM scheduled_messages WHERE (client_key = $1 OR id = $2) AND status NOT IN ('cancelled', 'failed')",
          [key, first],
        )
      ).rows.map((r) => r.id as string);
    for (let i = 0; i < 3; i++) {
      const at = async (cancelled: boolean, what: (id: string) => unknown) => {
        const key = randomUUID();
        const first = await anew(key);
        if (cancelled) await cancel(first);
        const both = i % 2 ? [create(key), what(first)] : [what(first), create(key)];
        const res = (await Promise.all(both))[i % 2 ? 0 : 1] as Response;
        return { key, first, status: res.status, body: await json(res) };
      };
      // deleted, softly then for good, at the same moment: the answer names a message that is there, or was then
      for (const del of [cancel, (id: string) => call('DELETE', `/api/mail/scheduled/${id}`)]) {
        const r = await at(false, del);
        expect(r.body.status).toBe('scheduled');
        expect(await alive(r.key, r.first)).toEqual(r.status === 201 ? [r.body.id] : []);
      }
      // the purge after ten minutes
      const purged = await at(true, (id) =>
        t.pool.query("DELETE FROM scheduled_messages WHERE id = $1 AND status = 'cancelled'", [id]),
      );
      expect([purged.status, await alive(purged.key, purged.first)]).toEqual([201, [purged.body.id]]);
    }
    // being sent, then sent: the first one's answer
    const key = randomUUID();
    const first = await anew(key);
    let go: () => void = () => {};
    const connect = deps.smtp.connect;
    deps.send.smtp = async (account) => {
      const send = await connect(account);
      return async (mail, options) => {
        await new Promise<void>((r) => {
          go = r;
        });
        return send(mail, options);
      };
    };
    const sent = run(first);
    await expect.poll(() => statusOf(first)).toBe('sending');
    expect(await json(await create(key))).toMatchObject({ id: first, status: 'sending' });
    await expect.poll(() => (go(), statusOf(first))).toBe('sent');
    expect(await sent).toBe('sent');
    expect(await json(await create(key))).toMatchObject({ id: first, status: 'sent' });
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('several times at once after a deletion, is scheduled once', async () => {
    for (let i = 0; i < 4; i++) {
      const key = randomUUID();
      await cancel(await anew(key));
      const seen = await Promise.all(
        Array.from({ length: 4 }, async () => {
          const res = await create(key);
          return { status: res.status, body: await json(res) };
        }),
      );
      expect(seen.map((s) => s.status).sort()).toEqual([200, 200, 200, 201]);
      expect(new Set(seen.map((s) => `${s.body.id} ${s.body.status}`)).size).toBe(1);
    }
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
