// When an uploaded file leaves the 100 MB a user may keep waiting (specs/api/mail-send.md#mailsenduploadattachment):
// once the message that carries it is sent, not before, and never with a draft. Runs on
// PGlite, and on a real PostgreSQL when PLIMAIL_TEST_DATABASE_URL is set.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import {
  accountId,
  attach,
  call,
  deps,
  type J,
  json,
  kept,
  NO_ANSWER,
  REFUSED,
  run,
  save,
  schedule,
  send,
  settled,
  t,
  upload,
  useSendWorld,
} from './testWorld.ts';
import { freeUploads, MAX_LIVE_BYTES } from './uploads.ts';

useSendWorld();

describe('the files of a message sent', () => {
  it('leave with it, and its retry still gets the first answer', async () => {
    const [file, other] = [await upload(), await upload('other.txt')];
    const key = randomUUID();
    const first = await send([file], {}, key);
    expect(first.status).toBe(200);
    expect(await kept()).toEqual([other]);
    const again = await send([file], {}, key);
    expect([again.status, await again.json()]).toEqual([200, await first.json()]);
    expect(deps.smtp.sent).toHaveLength(1);
    // another message that names it is told, and nothing of it goes out
    expect((await send([file], {}, randomUUID())).status).toBe(404);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('stay when the server refused it, and when nobody knows whether it left', async () => {
    const file = await upload();
    deps.smtp.failWith = REFUSED;
    expect((await send([file], {}, randomUUID())).status).toBe(500);
    expect(await kept()).toEqual([file]);
    deps.smtp.failWith = NO_ANSWER;
    const key = randomUUID();
    expect((await json(await send([file], {}, key))).code).toBe('check_sent');
    expect(await kept()).toEqual([file]);
    expect((await json(await send([file], {}, key))).code).toBe('check_sent');
    deps.smtp.failWith = null;
    expect((await send([file], {}, randomUUID())).status).toBe(200);
    expect(await kept()).toEqual([]);
  });

  it('stay while it is held and once it is undone, and leave when it does', async () => {
    const file = await upload();
    const held = await json(await send([file], { undoSeconds: 30 }, randomUUID()));
    expect(await kept()).toEqual([file]);
    expect((await json(await call('POST', `/api/mail/send/${held.pendingId}/cancel`, {}))).cancelled).toBe(
      true,
    );
    expect(await kept()).toEqual([file]);
    const key = randomUUID();
    const back = await json(await send([file], { undoSeconds: 30 }, key));
    await call('POST', `/api/mail/send/${back.pendingId}/now`, {});
    expect((await settled(back.pendingId)).status).toBe('sent');
    expect(await kept()).toEqual([]);
    expect((await send([file], { undoSeconds: 30 }, key)).status).toBe(200);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('are there after an undo that won over the send, and only then', async () => {
    const ends = new Set<boolean>();
    for (let i = 0; i < 24; i++) {
      const before = deps.smtp.sent.length;
      const file = await upload();
      const { pendingId } = await json(await send([file], { undoSeconds: 30 }, randomUUID()));
      const now = () => call('POST', `/api/mail/send/${pendingId}/now`, {});
      const undo = () => call('POST', `/api/mail/send/${pendingId}/cancel`, {});
      const both = i % 2 ? [now(), undo()] : [undo(), now()];
      const undone = (await json((await Promise.all(both))[i % 2 ? 1 : 0] as Response)).cancelled as boolean;
      ends.add(undone);
      expect((await settled(pendingId)).status).toBe(undone ? 'cancelled' : 'sent');
      expect(deps.smtp.sent.length - before).toBe(undone ? 0 : 1);
      expect(await kept()).toEqual(undone ? [file] : []);
      if (undone) await call('DELETE', `/api/mail/attachments/${file}`);
    }
    expect(ends.size).toBe(2);
  });

  it('never turn a retry that crosses the send into a lost file or a second message', async () => {
    for (let i = 0; i < 6; i++) {
      const before = deps.smtp.sent.length;
      const file = await upload();
      const key = randomUUID();
      const answers = await Promise.all(Array.from({ length: 4 }, () => send([file], {}, key)));
      expect(answers.map((r) => r.status).filter((s) => s !== 200 && s !== 409)).toEqual([]);
      expect(deps.smtp.sent.length - before).toBe(1);
    }
  });
});

describe('the files of a draft', () => {
  const pointer = (d: J) => ({ uid: d.uid, folder: d.folder, accountId });
  const discard = async (d: J) =>
    expect(
      (await call('DELETE', `/api/mail/draft/${d.uid}?accountId=${accountId}&folder=${d.folder}`)).status,
    ).toBe(200);

  it('still serve a composer left open on it, once another device saved over it', async () => {
    const file = await upload();
    const phone = await save([file]);
    await save([await upload()], phone);
    const own = await save([file], phone);
    expect((await send([file], { draft: pointer(own) })).status).toBe(200);
  });

  it('still serve a held send that is undone after its draft was taken back elsewhere', async () => {
    const file = await upload();
    const draft = await save([file]);
    const held = await json(await send([file], { draft: pointer(draft), undoSeconds: 30 }, randomUUID()));
    const elsewhere = await save([await upload()], draft);
    await discard(elsewhere);
    expect((await json(await call('POST', `/api/mail/send/${held.pendingId}/cancel`, {}))).cancelled).toBe(
      true,
    );
    expect((await send([file], {}, randomUUID())).status).toBe(200);
  });

  it('still serve its double, once one of the two is deleted', async () => {
    const file = await upload();
    const [one, two] = [await save([file]), await save([file])];
    await discard(one);
    const next = await save([file], two);
    expect((await send([file], { draft: pointer(next) })).status).toBe(200);
    expect(await kept()).toEqual([]);
  });
});

describe('the files of a scheduled message', () => {
  it('stay until it is sent, and its retry still gets the first answer', async () => {
    const file = await upload();
    const draft = await save([file]);
    const { id, create } = await schedule([file], {
      draft: { uid: draft.uid, folder: draft.folder, accountId },
    });
    expect(await kept()).toEqual([file]);
    expect(await run(id)).toBe('sent');
    await expect.poll(kept).toEqual([]);
    const again = await create();
    expect([again.status, await again.json()]).toMatchObject([200, { id, status: 'sent' }]);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('stay when it may have left, until the user says it did', async () => {
    const file = await upload();
    const { id } = await schedule([file]);
    deps.smtp.failWith = NO_ANSWER;
    expect(await run(id)).toBe('uncertain');
    expect(await kept()).toEqual([file]);
    expect((await call('POST', `/api/mail/scheduled/${id}/mark-sent`, {})).status).toBe(200);
    expect(await kept()).toEqual([]);
  });
});

describe('the 100 MB', () => {
  it('say what fills them and when room comes back, which sending does', async () => {
    const file = await upload();
    await t.pool.query('UPDATE mail_attachment_uploads SET size = $2 WHERE id = $1', [file, MAX_LIVE_BYTES]);
    const full = await attach('b.txt');
    expect(full.status).toBe(413);
    expect(await json(full)).toMatchObject({
      code: 'attachment_storage_full',
      error: expect.stringMatching(/100 MB.*sent.*remove.*24 hours/),
    });
    await t.pool.query('UPDATE mail_attachment_uploads SET size = 1 WHERE id = $1', [file]);
    expect((await send([file])).status).toBe(200);
    expect((await attach('b.txt')).status).toBe(201);
  });

  it('are freed of the user’s own files only', async () => {
    const file = await upload();
    await freeUploads(t.db, await addUser(t.db, `bob-${randomUUID().slice(0, 8)}`), [file, 'nope']);
    expect(await kept()).toEqual([file]);
  });
});
