import { randomUUID } from 'node:crypto';
import type { MessageRef } from '@plimail/contract';
import { SharedBudget } from '@plimail/core';
import { parseMessage } from '@plimail/mime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';

// Every route answer is checked against the contract (createTestApp turns validateResponses on).

const XRW = { 'X-Requested-With': 'Plimail' };
const USER = 'user-1';
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// biome-ignore lint/suspicious/noExplicitAny: test bodies are read loosely
type J = Record<string, any>;
const json = async (r: Response | Promise<Response>): Promise<J> => (await (await r).json()) as J;

const messageIdOf = (raw: Uint8Array) =>
  /^Message-ID:\s*(<[^>]+>)/im.exec(Buffer.from(raw).toString('latin1'))?.[1] ?? null;

/** Makes the fake engine behave like a server on what the send side reads back. */
function withPlannedCalls(deps: TestDeps) {
  const e = deps.engine;
  const find = (ref: MessageRef) => e.messages(ref.accountId, ref.folder).find((m) => m.uid === ref.uid);
  const originalAppend = e.append.bind(e);
  Object.assign(e, {
    // Like a server: the stored copy keeps its own Message-ID.
    append: async (accountId: string, folder: string, raw: Uint8Array, flags: string[]) => {
      const uid = await originalAppend(accountId, folder, raw, flags);
      const m = uid === null ? undefined : find({ accountId, folder, uid, messageId: null });
      if (m) m.messageId = messageIdOf(raw);
      return uid;
    },
    fetchRaw: async (ref: MessageRef) => {
      const m = find(ref);
      if (!m) throw new Error('gone');
      return m.raw;
    },
    fetchHeaders: async (ref: MessageRef, opts?: { withFlags?: boolean }) => {
      const m = find(ref);
      if (!m) throw new Error('gone');
      const raw = Buffer.from(m.raw);
      const end = raw.toString('latin1').search(/\r?\n\r?\n/);
      const headers = end === -1 ? raw : raw.subarray(0, end);
      return opts?.withFlags ? { headers, flags: [...m.flags].sort() } : headers;
    },
    fetchParts: async (_ref: MessageRef, ids: string[]) =>
      ids.map((partId) => ({
        partId,
        contentType: 'text/plain',
        filename: 'a.txt',
        data: Buffer.from('part'),
      })),
    findUidByMessageId: async (accountId: string, folder: string, messageId: string) =>
      e.messages(accountId, folder).find((m) => m.messageId === messageId)?.uid ?? null,
    removeDraft: async (accountId: string, folder: string, uid: number) => {
      const m = find({ accountId, folder, uid, messageId: null });
      if (m) await e.remove([{ accountId, folder, uid, messageId: m.messageId }]);
      return 'removed';
    },
  });
}

/** An account as the accounts domain stores it, with the folders sync would find. */
async function addAccount(d: TestDeps, userId: string, signature: string | null = null) {
  const a = await d.mailAccounts.store.insert(userId, {
    name: 'Ana',
    sender_name: null,
    email_address: 'ana@example.test',
    color: '#000000',
    icon: null,
    protocol: 'imap',
    imap_host: 'imap.example.test',
    imap_port: 993,
    imap_tls: true,
    imap_skip_tls_verify: false,
    smtp_host: 'smtp.example.test',
    smtp_port: 587,
    smtp_tls: 'STARTTLS',
    auth_user: 'ana',
    auth_pass: 'secret',
    smtp_auth_user: null,
    smtp_auth_pass: null,
    signature,
    signature_enabled: signature !== null,
  });
  d.sendTables.addFolders(a.id);
  return a;
}

/** The mail server cannot be read: every read of a message fails. */
function withFailingReads(d: TestDeps) {
  const down = async () => {
    throw new Error('connection lost');
  };
  Object.assign(d.engine, { fetchRaw: down, fetchHeaders: down, fetchParts: down });
}

let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie: string;
let accountId: string;

beforeEach(async () => {
  deps = createTestDeps();
  ({ app } = createTestApp(deps));
  deps.users.add(USER);
  cookie = await loginCookie(deps, { userId: USER });
  accountId = (await addAccount(deps, USER)).id;
  for (const folder of ['INBOX', 'Sent', 'Drafts'])
    await deps.engine
      .start(accountId)
      .then(() => deps.engine.seed(accountId, folder, { messageId: '<seed@x>' }));
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: {
      cookie,
      ...XRW,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

describe('mailSend.send', () => {
  it('needs a session', async () => {
    const res = await app.request('/api/mail/send', { method: 'POST', headers: XRW });
    expect(res.status).toBe(401);
  });

  it('checks accountId and to first, then the input, and refuses PGP', async () => {
    expect(await (await call('POST', '/api/mail/send', { to: ['a@b.c'] })).json()).toEqual({
      error: 'accountId and to required',
    });
    const bad = await call('POST', '/api/mail/send', { accountId, to: ['nope'] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'to[0] is not a valid email address' });
    const pgp = await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], pgp: { encrypted: 'x' } });
    expect(pgp.status).toBe(400);
    expect(await pgp.json()).toEqual({ error: 'pgp.encrypted must be an armored OpenPGP message' });
    expect(deps.smtp.sent).toHaveLength(0);
  });

  describe('an encrypted message', () => {
    const ARMOR = '-----BEGIN PGP MESSAGE-----\n\nwcBMA0hello\n=abcd\n-----END PGP MESSAGE-----';

    it('goes out as RFC 3156 multipart/encrypted with the ciphertext and nothing of the text in the clear', async () => {
      const res = await call('POST', '/api/mail/send', {
        accountId,
        to: ['a@b.c'],
        bcc: ['hidden@b.c'],
        subject: 'Hello',
        body: '',
        pgp: { encrypted: ARMOR },
      });
      expect(res.status).toBe(200);
      expect(deps.smtp.sent).toHaveLength(1);
      const mail = deps.smtp.sent[0]?.mail as { raw: Buffer; envelope: { to: string[] } };
      const raw = mail.raw.toString('latin1');
      expect(raw).toMatch(/^Content-Type: multipart\/encrypted; protocol="application\/pgp-encrypted";/im);
      expect(raw).toContain('Version: 1');
      expect(raw).toContain(ARMOR.replace(/\n/g, '\r\n'));
      expect(raw).toMatch(/^Subject: Hello/im);
      // Blind copies are in the envelope only: no header tells the other recipients.
      expect(raw).not.toMatch(/^bcc:/im);
      expect(raw).not.toContain('hidden@b.c');
      expect(mail.envelope.to).toEqual(['a@b.c', 'hidden@b.c']);
    });

    it('goes out as multipart/signed with the signed entity byte for byte, and no Bcc header', async () => {
      const entity =
        'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\nSigned text\r\n';
      const signature =
        '-----BEGIN PGP SIGNATURE-----\n\niQEzBAABCAAdFiEE\n=abcd\n-----END PGP SIGNATURE-----';
      const res = await call('POST', '/api/mail/send', {
        accountId,
        to: ['a@b.c'],
        bcc: ['hidden@b.c'],
        subject: 'Signed',
        pgp: { signed: { content: Buffer.from(entity).toString('base64'), signature } },
      });
      expect(res.status).toBe(200);
      const mail = deps.smtp.sent[0]?.mail as { raw: Buffer; envelope: { to: string[] } };
      const raw = mail.raw.toString('latin1');
      expect(raw).toMatch(
        /^Content-Type: multipart\/signed; protocol="application\/pgp-signature";\s+micalg=pgp-sha256/im,
      );
      const boundary = /boundary="([^"]+)"/.exec(raw)?.[1] as string;
      const first = raw.indexOf(`--${boundary}\r\n`) + boundary.length + 4;
      const second = raw.indexOf(`\r\n--${boundary}\r\n`, first);
      // what the browser signed, with nothing added or re-encoded on the way
      expect(raw.slice(first, second)).toBe(entity);
      expect(raw).toContain('Content-Type: application/pgp-signature');
      expect(raw).toContain(signature.replace(/\n/g, '\r\n'));
      expect(raw).not.toMatch(/^bcc:/im);
      expect(mail.envelope.to).toEqual(['a@b.c', 'hidden@b.c']);
    });

    it('refuses files, forwarded parts and a malformed message, and never sends them in the clear', async () => {
      const base = { accountId, to: ['a@b.c'], pgp: { encrypted: ARMOR } };
      for (const extra of [
        { attachments: [{ filename: 'a.txt', content: 'eA==' }] },
        { forwardedMessages: [randomUUID()] },
      ]) {
        const res = await call('POST', '/api/mail/send', { ...base, ...extra });
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          error: 'An encrypted message carries its attachments inside the encryption',
        });
      }
      for (const encrypted of [
        '-----BEGIN PGP MESSAGE-----\nx',
        'hello\n',
        ARMOR.replace('hello', 'h\u00e9llo'),
      ]) {
        const res = await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], pgp: { encrypted } });
        expect(res.status, encrypted).toBe(400);
      }
      expect(deps.smtp.sent).toHaveLength(0);
    });
  });

  it('refuses more than 100 recipients in to, cc and bcc together, before any SMTP', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `r${i}@example.org`);
    const res = await call('POST', '/api/mail/send', { accountId, to: many(60), bcc: many(41) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Too many recipients (max 100)' });
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('limits a user to 30 sends a minute, with Retry-After, and not the others', async () => {
    const send = () => call('POST', '/api/mail/send', { accountId, to: ['a@b.c'] });
    for (let i = 0; i < 30; i++) expect((await send()).status).toBe(200);
    // A body without account or recipient still answers its 400 and is not counted.
    expect((await call('POST', '/api/mail/send', { to: ['a@b.c'] })).status).toBe(400);
    const over = await send();
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await over.json()).toEqual({
      error: 'Too many messages sent in a short time. Try again in a minute.',
      code: 'rate_limited',
    });
    expect(deps.smtp.sent).toHaveLength(30);
    deps.users.add('user-2');
    const other = await loginCookie(deps, { userId: 'user-2' });
    const res = await app.request('/api/mail/send', {
      method: 'POST',
      headers: { cookie: other, ...XRW, 'content-type': 'application/json' },
      body: JSON.stringify({ accountId, to: ['a@b.c'] }),
    });
    expect(res.status).toBe(404); // counted apart: user-2 reaches the account lookup
  });

  it('answers 404 for an account that is not the user’s, even a non-UUID one', async () => {
    const other = (await addAccount(deps, 'someone-else')).id;
    for (const id of [other, 'not-a-uuid']) {
      const res = await call('POST', '/api/mail/send', { accountId: id, to: ['a@b.c'] });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Account not found' });
    }
  });

  it('sends at once, copies to Sent exactly once, writes the Sent row and learns the recipients', async () => {
    const res = await call('POST', '/api/mail/send', {
      accountId,
      to: ['Bob <bob@example.org>'],
      bcc: ['hidden@example.org'],
      subject: 'Hi',
      body: 'Hello',
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ ok: true, sentFolder: 'Sent' });
    expect(deps.smtp.sent).toHaveLength(1);
    expect((deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.subject).toBe('Hi');
    const sent = deps.engine.messages(accountId, 'Sent');
    expect(sent).toHaveLength(2); // the seed and our copy
    expect(Buffer.from(sent[1]?.raw ?? []).toString()).toMatch(/^Bcc: hidden@example.org/m);
    expect(
      [...deps.sendTables.messages.values()].some(
        (m) => m.folder === 'Sent' && m.message_id === body.messageId,
      ),
    ).toBe(true);
    expect(deps.sendTables.contacts.get(`${USER}:bob@example.org`)?.sendCount).toBe(1);
  });

  it('replays the answer for the same idempotency key without sending again', async () => {
    const send = () =>
      call('POST', '/api/mail/send', { accountId, to: ['a@b.c'] }, { 'X-Idempotency-Key': 'k1' });
    const first = await (await send()).json();
    const second = await (await send()).json();
    expect(second).toEqual(first);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('answers an SMTP failure with the user wording and code', async () => {
    deps.smtp.failWith = Object.assign(
      new Error('535 5.7.139 SmtpClientAuthentication is disabled for the Tenant'),
      {
        responseCode: 535,
      },
    );
    const res = await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'] });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: 'smtp_auth_disabled' });
    deps.smtp.failWith = new Error('connect ECONNREFUSED 10.0.0.1:587');
    const again = await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'] });
    expect(await again.json()).toEqual({
      error: 'Could not connect to the mail server. Check your SMTP settings.',
      code: 'not_sent',
    });
  });

  it('holds a send for the undo window: status, send now, cancel', async () => {
    const held = await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], undoSeconds: 10 });
    expect(held.status).toBe(202);
    const { pendingId } = await json(held);
    expect(await (await call('GET', `/api/mail/send/${pendingId}`)).json()).toEqual({ status: 'pending' });
    expect(deps.smtp.sent).toHaveLength(0);

    const now = await (await call('POST', `/api/mail/send/${pendingId}/now`)).json();
    expect(now).toEqual({ started: true, status: 'sending' });
    await deps.send.outbox.held.flush(1000);
    expect(deps.smtp.sent).toHaveLength(1);
    expect(await (await call('GET', `/api/mail/send/${pendingId}`)).json()).toMatchObject({ status: 'sent' });
    // Too late to cancel: the answer says what happened.
    expect(await (await call('POST', `/api/mail/send/${pendingId}/cancel`)).json()).toMatchObject({
      cancelled: false,
      status: 'sent',
    });

    const other = await json(call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], undoSeconds: 10 }));
    expect(await (await call('POST', `/api/mail/send/${other.pendingId}/cancel`)).json()).toEqual({
      cancelled: true,
    });
    expect(await (await call('GET', `/api/mail/send/${other.pendingId}`)).json()).toEqual({
      status: 'cancelled',
    });
    expect((await call('GET', '/api/mail/send/not-a-uuid')).status).toBe(400);
    expect(await (await call('GET', `/api/mail/send/${randomUUID()}`)).json()).toEqual({ status: 'unknown' });
  });

  it('inlines the user’s signature images and drops one they do not have', async () => {
    const up = await app.request('/api/signature-images', {
      method: 'POST',
      headers: { cookie, ...XRW, 'content-type': 'image/png' },
      body: PNG_1x1,
    });
    const { url } = await json(up);
    const sig = `<p>Ana</p><img src="${url}"><img src="/api/signature-images/${randomUUID()}">`;
    await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], body: 'x', editedSignature: sig });
    const html = String((deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.html);
    expect(html).toMatch(/src="cid:/);
    expect(html).not.toMatch(/signature-images/);
    expect(
      ((deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.attachments as unknown[]).length,
    ).toBe(1);
  });

  it('sends the stored signature image with a plain-text body, as the iOS app writes it', async () => {
    // The app sends its text as plain text and no editedSignature: the server adds the stored signature.
    const { url } = await json(
      app.request('/api/signature-images', {
        method: 'POST',
        headers: { cookie, ...XRW, 'content-type': 'image/png' },
        body: PNG_1x1,
      }),
    );
    const signed = await addAccount(deps, USER, `<div>Noé</div><div><img src="${url}" width="120"></div>`);
    const res = await call('POST', '/api/mail/send', {
      accountId: signed.id,
      to: ['a@b.c'],
      subject: 'Hi',
      body: 'Hello',
      bodyIsHtml: false,
    });
    expect(res.status).toBe(200);
    const mail = (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail;
    const html = String(mail.html);
    expect(html).toContain('Hello');
    expect(html).toMatch(/<img src="cid:[^"]+" width="120"/);
    expect(html).not.toContain('/api/');
    const parts = mail.attachments as Array<{
      cid?: string;
      contentDisposition?: string;
      contentType?: string;
    }>;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ contentDisposition: 'inline', contentType: 'image/png' });
    expect(html).toContain(`cid:${parts[0]?.cid}`);
    expect(String(mail.text)).toContain('-- \nNoé');
  });

  it('inlines signature images kept in the body and drops other images of this server', async () => {
    const { url } = await json(
      app.request('/api/signature-images', {
        method: 'POST',
        headers: { cookie, ...XRW, 'content-type': 'image/png' },
        body: PNG_1x1,
      }),
    );
    const body = `<p>Hi</p><div data-plimail-signature="1"><img src="${url}" width="120"></div><img src="/api/mail/messages/x/attachments/1"><img src="https://example.org/a.png">`;
    await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], body, bodyIsHtml: true });
    const mail = (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail;
    const html = String(mail.html);
    expect(html).toMatch(/<img src="cid:[0-9a-f]+@example\.test" width="120"/);
    expect(html).not.toMatch(/\/api\//);
    expect(html).toContain('https://example.org/a.png');
    const parts = mail.attachments as Array<{
      cid?: string;
      contentDisposition?: string;
      contentType?: string;
    }>;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ contentDisposition: 'inline', contentType: 'image/png' });
    expect(html).toContain(`cid:${parts[0]?.cid}`);
  });

  it('forwards a whole message from the mail server, or 502 when the server cannot be read', async () => {
    const raw = Buffer.from('Message-ID: <fw@x>\r\nSubject: Old news\r\n\r\nbody\r\n');
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<fw@x>', raw });
    const row = deps.sendTables.addMessage(accountId, { uid, message_id: '<fw@x>', subject: 'Old news' });
    const body = { accountId, to: ['a@b.c'], forwardedMessages: [row.id] };
    withFailingReads(deps);
    const without = await call('POST', '/api/mail/send', body);
    expect(without.status).toBe(502);
    expect(await without.json()).toEqual({ error: 'Could not fetch the forwarded message' });

    withPlannedCalls(deps);
    expect((await call('POST', '/api/mail/send', body)).status).toBe(200);
    const att = (
      (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.attachments as Array<{
        filename: string;
        contentType: string;
      }>
    )[0];
    expect(att).toMatchObject({ filename: 'Old news.eml', contentType: 'message/rfc822' });
    // The same message asked twice is attached once.
    expect(
      (await call('POST', '/api/mail/send', { ...body, forwardedMessages: [row.id, row.id] })).status,
    ).toBe(200);
    expect(
      ((deps.smtp.sent[1] as (typeof deps.smtp.sent)[number]).mail.attachments as unknown[]).length,
    ).toBe(1);
    const missing = await call('POST', '/api/mail/send', { ...body, forwardedMessages: [randomUUID()] });
    expect(await missing.json()).toEqual({ error: 'Forwarded message not found' });
  });
});

describe('drafts', () => {
  beforeEach(() => withPlannedCalls(deps));

  it('saves a draft, then replaces it, removing the old copy only after the new one is stored', async () => {
    const first = await json(
      call('POST', '/api/mail/draft', { accountId, subject: 'D1', includeIdentity: true }),
    );
    expect(first).toMatchObject({ folder: 'Drafts', messageId: expect.stringMatching(/^</) });
    const second = await json(
      call('POST', '/api/mail/draft', {
        accountId,
        subject: 'D2',
        existingUid: first.uid,
        existingFolder: 'Drafts',
        existingAccountId: accountId,
      }),
    );
    const uids = deps.engine.messages(accountId, 'Drafts').map((m) => m.uid);
    expect(uids).toContain(second.uid);
    expect(uids).not.toContain(first.uid);
  });

  it('keeps an encrypted draft from clients that cannot read it', async () => {
    const encrypted = '-----BEGIN PGP MESSAGE-----\n\nwcBMA0\n=abcd\n-----END PGP MESSAGE-----';
    const inbox = deps.sendTables.addMessage(accountId, { message_id: '<orig9@x>' });
    const saved = await json(
      call('POST', '/api/mail/draft', {
        accountId,
        to: ['b@example.test'],
        subject: 'S',
        inReplyTo: '<orig9@x>',
        pgp: { encrypted },
      }),
    );
    const stored = () => deps.engine.messages(accountId, 'Drafts').find((m) => m.uid === saved.uid);
    const raw = Buffer.from(stored()?.raw ?? '').toString('latin1');
    expect(raw).toMatch(/^Content-Type: multipart\/encrypted/im);
    expect(raw).toContain('BEGIN PGP MESSAGE');
    const old = { existingUid: saved.uid, existingFolder: 'Drafts' };
    const blind = await call('POST', '/api/mail/draft', { accountId, subject: 'S', body: '', ...old });
    expect(blind.status).toBe(409);
    expect(await blind.json()).toMatchObject({ code: 'draft_encrypted' });
    const path = `/api/mail/draft/${saved.uid}?accountId=${accountId}&folder=Drafts`;
    expect((await call('DELETE', path)).status).toBe(409);
    // A reply from a phone starts anew rather than from an empty copy of it.
    expect(await json(call('GET', `/api/mail/messages/${inbox.id}/reply-draft?open=true`))).toEqual({
      draft: null,
    });
    expect(stored()).toBeDefined();
    expect((await call('DELETE', `${path}&encrypted=1`)).status).toBe(200);
    expect(stored()).toBeUndefined();
  });

  it('saves a draft with its signature image as one inline part, never as a Plimail URL', async () => {
    const { url } = await json(
      app.request('/api/signature-images', {
        method: 'POST',
        headers: { cookie, ...XRW, 'content-type': 'image/png' },
        body: PNG_1x1,
      }),
    );
    const saved = await json(
      call('POST', '/api/mail/draft', {
        accountId,
        subject: 'With logo',
        body: `<p>Draft</p><img src="${url}">`,
        bodyIsHtml: true,
        editedSignature: `<p>Ana</p><img src="${url}">`,
      }),
    );
    const m = deps.engine.messages(accountId, 'Drafts').find((x) => x.uid === saved.uid);
    const raw = Buffer.from(m?.raw ?? []).toString('latin1');
    expect(raw).toMatch(/Content-Type: multipart\/related/i);
    // One image named in the body and in the signature: one part, referenced twice.
    expect(raw.match(/^Content-ID: </gim)).toHaveLength(1);
    // The HTML part is quoted-printable: soft line breaks joined, `=3D` is `=`.
    const html = raw.replace(/=\r?\n/g, '').replaceAll('=3D', '=');
    expect(html.match(/<img src="cid:/g)).toHaveLength(2);
    expect(html).not.toContain('/api/signature-images');
  });
  it('limits a user to 60 draft saves a minute, with Retry-After, and not the others', async () => {
    // Counted first, whatever the body: an invalid one is as cheap to refuse as to count.
    for (let i = 0; i < 59; i++) expect((await call('POST', '/api/mail/draft', {})).status).toBe(400);
    expect((await call('POST', '/api/mail/draft', { accountId, subject: 'D' })).status).toBe(200);
    const stored = deps.engine.messages(accountId, 'Drafts').length;
    const over = await call('POST', '/api/mail/draft', { accountId, subject: 'D' });
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await over.json()).toEqual({
      error: 'Too many draft saves in a short time. Try again in a minute.',
      code: 'rate_limited',
    });
    expect(deps.engine.messages(accountId, 'Drafts')).toHaveLength(stored);
    deps.users.add('user-2');
    const other = await loginCookie(deps, { userId: 'user-2' });
    const res = await app.request('/api/mail/draft', {
      method: 'POST',
      headers: { cookie: other, ...XRW, 'content-type': 'application/json' },
      body: JSON.stringify({ accountId, subject: 'D' }),
    });
    expect(res.status).toBe(404); // counted apart: user-2 reaches the account lookup
  });

  it('deletes a draft, refuses a range, and keeps a copy that changed on the server', async () => {
    expect((await call('DELETE', `/api/mail/draft/1:*?accountId=${accountId}&folder=Drafts`)).status).toBe(
      400,
    );
    expect(await (await call('DELETE', `/api/mail/draft/5?folder=Drafts`)).json()).toEqual({
      error: 'accountId and folder required',
    });
    // The uid is read before the query: a bad uid with no query is `Invalid uid`.
    expect(await (await call('DELETE', `/api/mail/draft/abc`)).json()).toEqual({ error: 'Invalid uid' });
    const saved = await json(call('POST', '/api/mail/draft', { accountId, subject: 'D' }));
    // Another client put a different message at that uid.
    const m = deps.engine.messages(accountId, 'Drafts').find((x) => x.uid === saved.uid);
    if (m) m.messageId = '<other@x>';
    const changed = await call('DELETE', `/api/mail/draft/${saved.uid}?accountId=${accountId}&folder=Drafts`);
    expect(changed.status).toBe(409);
    expect(deps.engine.messages(accountId, 'Drafts').some((x) => x.uid === saved.uid)).toBe(true);

    const fresh = await json(call('POST', '/api/mail/draft', { accountId, subject: 'D' }));
    const ok = await call('DELETE', `/api/mail/draft/${fresh.uid}?accountId=${accountId}&folder=Drafts`);
    expect(await ok.json()).toEqual({ ok: true });
    expect(deps.engine.messages(accountId, 'Drafts').some((x) => x.uid === fresh.uid)).toBe(false);
  });

  it('reopens a reply draft with its priority and read receipt request', async () => {
    const inbox = deps.sendTables.addMessage(accountId, { message_id: '<orig2@x>' });
    const seed = (messageId: string, headers: string) => {
      const uid = deps.engine.seed(accountId, 'Drafts', {
        messageId,
        // The engine of these tests reads the headers from the raw copy, as a server would.
        raw: Buffer.from(`Message-ID: ${messageId}\r\n${headers}\r\nDraft\r\n`),
        body: { html: '<p>Draft</p>', text: 'Draft', attachments: [] },
      });
      deps.sendTables.addMessage(accountId, {
        folder: 'Drafts',
        uid,
        message_id: messageId,
        in_reply_to: '<orig2@x>',
      });
    };
    seed('<re2@x>', 'X-Priority: 5 (Lowest)\r\nDisposition-Notification-To: <me@example.test>\r\n');
    const open = await json(call('GET', `/api/mail/messages/${inbox.id}/reply-draft?open=true`));
    expect(open.body).toMatchObject({ priority: 'low', readReceipt: true });
    // Without `open` the body is not read, and neither are the headers.
    const closed = await json(call('GET', `/api/mail/messages/${inbox.id}/reply-draft`));
    expect(closed.body).toBeUndefined();
  });

  it('reads a draft without priority headers as normal, without a read receipt', async () => {
    const inbox = deps.sendTables.addMessage(accountId, { message_id: '<orig3@x>' });
    const uid = deps.engine.seed(accountId, 'Drafts', {
      messageId: '<re3@x>',
      raw: Buffer.from('Message-ID: <re3@x>\r\nImportance: High\r\n\r\nDraft\r\n'),
      body: { html: '<p>Draft</p>', text: 'Draft', attachments: [] },
    });
    deps.sendTables.addMessage(accountId, {
      folder: 'Drafts',
      uid,
      message_id: '<re3@x>',
      in_reply_to: '<orig3@x>',
    });
    const open = await json(call('GET', `/api/mail/messages/${inbox.id}/reply-draft?open=true`));
    expect(open.body).toMatchObject({ priority: 'high', readReceipt: false });
  });

  it('finds the reply draft of an Inbox message from the cache, and opens it', async () => {
    const inbox = deps.sendTables.addMessage(accountId, { message_id: '<orig@x>' });
    const uid = deps.engine.seed(accountId, 'Drafts', {
      messageId: '<re@x>',
      body: {
        html: '<p>Draft</p>',
        text: 'Draft',
        attachments: [{ partId: '2', filename: 'a.pdf', contentType: 'application/pdf', size: 3 }],
      },
    });
    deps.sendTables.addMessage(accountId, {
      folder: 'Drafts',
      uid,
      message_id: '<re@x>',
      in_reply_to: '<orig@x>',
    });
    const ind = await (
      await call('POST', '/api/mail/reply-drafts/indicators', { ids: [inbox.id, randomUUID()] })
    ).json();
    expect(ind).toEqual({ indicators: { [inbox.id]: { exists: true, accountId } } });
    const open = await json(call('GET', `/api/mail/messages/${inbox.id}/reply-draft?open=true`));
    expect(open.draft).toMatchObject({ folder: 'Drafts', uid, message_id: '<re@x>' });
    expect(open.body.html).toContain('Draft');
    // The draft's files come with the body, as the message body route lists them.
    expect(open.body.attachments).toEqual([
      { part: '2', filename: 'a.pdf', type: 'application/pdf', size: 3 },
    ]);
    // An empty list answers no indicators; a non-UUID id refuses the whole list (old draft.js l. 173).
    expect(await json(call('POST', '/api/mail/reply-drafts/indicators', { ids: [] }))).toEqual({
      indicators: {},
    });
    expect((await call('POST', '/api/mail/reply-drafts/indicators', { ids: ['nope'] })).status).toBe(400);
    const bad = await call('GET', `/api/mail/messages/${inbox.id}/reply-draft?accountId=nope`);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'Could not check reply drafts' });
  });
});

describe('forward as attachment', () => {
  beforeEach(() => withPlannedCalls(deps));

  const rawOf = (uid: number | null, folder = 'Drafts') =>
    Buffer.from(deps.engine.messages(accountId, folder).find((m) => m.uid === uid)?.raw ?? []);
  const original = () => {
    const raw = Buffer.from(
      'Message-ID: <fw@x>\r\nSubject: Old news\r\nFrom: bob@example.org\r\n\r\nbody\r\n',
    );
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<fw@x>', raw });
    return {
      raw,
      row: deps.sendTables.addMessage(accountId, { uid, message_id: '<fw@x>', subject: 'Old news' }),
    };
  };

  it('forwards a whole message as message/rfc822 from forwardedAttachments, in a send and in a draft', async () => {
    const { row } = original();
    const fwd = { forwardedAttachments: [{ messageId: row.id, part: 'rfc822' }] };
    expect((await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], ...fwd })).status).toBe(200);
    const sent = (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.attachments as Array<{
      filename: string;
      contentType: string;
    }>;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ filename: 'Old news.eml', contentType: 'message/rfc822' });

    // The draft keeps it: the stored copy parses back with the original as a message/rfc822 part.
    const saved = await json(
      call('POST', '/api/mail/draft', { accountId, subject: 'Fwd: Old news', ...fwd }),
    );
    const parsed = await parseMessage(rawOf(saved.uid));
    expect(parsed.attachments).toEqual([
      expect.objectContaining({
        contentType: 'message/rfc822',
        filename: 'Old news.eml',
        disposition: 'attachment',
      }),
    ]);
    expect(rawOf(saved.uid).toString('latin1')).toContain('Subject: Old news');
  });

  it("answers 404 for another user's message, and never fetches it", async () => {
    deps.users.add('user-2');
    const other = await addAccount(deps, 'user-2');
    const raw = Buffer.from('Subject: Secret\r\n\r\nx\r\n');
    const uid = deps.engine.seed(other.id, 'INBOX', { messageId: '<s@x>', raw });
    const theirs = deps.sendTables.addMessage(other.id, { uid, message_id: '<s@x>', subject: 'Secret' });
    const fetched: unknown[] = [];
    Object.assign(deps.engine, { fetchRaw: async (ref: unknown) => fetched.push(ref) && raw });
    const fwd = { forwardedAttachments: [{ messageId: theirs.id, part: 'rfc822' }] };
    for (const [path, body] of [
      ['/api/mail/send', { accountId, to: ['a@b.c'], ...fwd }],
      ['/api/mail/draft', { accountId, ...fwd }],
    ] as const) {
      const res = await call('POST', path, body);
      expect([path, res.status, await res.json()]).toEqual([
        path,
        404,
        { error: 'Forwarded message not found' },
      ]);
    }
    expect(fetched).toEqual([]);
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('refuses a whole message over 25 MB with the files, and more than 20 whole messages', async () => {
    const { row } = original();
    Object.assign(deps.engine, { fetchRaw: async () => new Uint8Array(26 * 1024 * 1024) });
    const fwd = { forwardedAttachments: [{ messageId: row.id, part: 'rfc822' }] };
    for (const [path, body] of [
      ['/api/mail/send', { accountId, to: ['a@b.c'], ...fwd }],
      ['/api/mail/draft', { accountId, ...fwd }],
    ] as const) {
      const res = await call('POST', path, body);
      expect([path, res.status, await res.json()]).toEqual([
        path,
        400,
        { error: 'Total attachment size exceeds 25 MB' },
      ]);
    }
    const many = Array.from({ length: 21 }, () => ({ messageId: randomUUID(), part: 'rfc822' }));
    const res = await call('POST', '/api/mail/send', {
      accountId,
      to: ['a@b.c'],
      forwardedAttachments: many,
    });
    expect(await res.json()).toEqual({ error: 'Too many forwarded messages (max 20)' });
    expect(deps.smtp.sent).toHaveLength(0);
  });
});

/** A mail as Apple Mail or Thunderbird write one: the HTML shows a logo by cid, a PDF goes beside it. */
function mailWithFiles(): Buffer {
  const b64 = (b: Buffer) => b.toString('base64').replace(/.{1,76}/g, '$&\r\n');
  return Buffer.from(
    [
      'Message-ID: <orig@example.org>',
      'Subject: Facture',
      'From: Bob <bob@example.org>',
      'To: ana@example.test',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="mix"',
      '',
      '--mix',
      'Content-Type: multipart/related; boundary="rel"',
      '',
      '--rel',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Bonjour,</p><p><img src="cid:logo@orig.example" alt="logo"></p><img src="cid:missing@orig.example">',
      '--rel',
      'Content-Type: image/png; name="logo.png"',
      'Content-Transfer-Encoding: base64',
      'Content-ID: <logo@orig.example>',
      'Content-Disposition: inline; filename="logo.png"',
      '',
      b64(PNG_1x1),
      '--rel--',
      '--mix',
      'Content-Type: application/pdf; name="facture.pdf"',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="facture.pdf"',
      '',
      b64(Buffer.from('%PDF-1.4\n%facture\n')),
      '--mix--',
      '',
    ].join('\r\n'),
  );
}

describe('forward with the files and the inline images of the original', () => {
  beforeEach(() => withPlannedCalls(deps));

  const seedOriginal = async () => {
    const raw = mailWithFiles();
    const parsed = await parseMessage(raw);
    const pdf = parsed.attachments.find((a) => a.contentType === 'application/pdf');
    const logo = parsed.attachments.find((a) => a.contentId === 'logo@orig.example');
    if (!pdf || !logo) throw new Error('fixture does not parse');
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<orig@example.org>', raw });
    const row = deps.sendTables.addMessage(accountId, {
      uid,
      message_id: '<orig@example.org>',
      subject: 'Facture',
      // The stored list, as the body route writes it: the logo the HTML shows is not in it.
      attachments: [{ part: pdf.partId, filename: 'facture.pdf', size: 20 }],
    });
    const bytes: Record<string, { contentType: string; data: Buffer }> = {
      [pdf.partId]: { contentType: 'application/pdf', data: Buffer.from('%PDF-1.4\n%facture\n') },
      [logo.partId]: { contentType: 'image/png', data: PNG_1x1 },
    };
    Object.assign(deps.engine, {
      fetchParts: async (_ref: MessageRef, ids: string[]) =>
        ids.flatMap((partId) => {
          const b = bytes[partId];
          return b ? [{ partId, contentType: b.contentType, filename: null, data: b.data }] : [];
        }),
    });
    return { row, pdf, logo };
  };

  it('mailSend.getQuote gives the HTML with its cid references and the inline images they name', async () => {
    const { row, logo } = await seedOriginal();
    const res = await call('GET', `/api/mail/messages/${row.id}/quote`);
    expect(res.status).toBe(200);
    const quote = await json(res);
    expect(quote.html).toContain('src="cid:logo@orig.example"');
    expect(quote.inline).toEqual([
      { part: logo.partId, contentId: 'logo@orig.example', type: 'image/png', size: PNG_1x1.length },
    ]);
    expect((await call('GET', `/api/mail/messages/${randomUUID()}/quote`)).status).toBe(404);
    expect(await json(call('GET', '/api/mail/messages/nope/quote'))).toEqual({ error: 'Invalid message ID' });
  });

  it('sends the PDF as a file and the logo inline under its own Content-ID; a draft keeps both', async () => {
    const { row, pdf, logo } = await seedOriginal();
    const quote = await json(call('GET', `/api/mail/messages/${row.id}/quote`));
    const body = {
      accountId,
      to: ['carl@example.org'],
      subject: 'Fwd: Facture',
      body: '<p>Pour info</p>',
      bodyIsHtml: true,
      quotedBodyHtml: `<div>---------- Message transféré ----------</div>${quote.html}`,
      forwardedAttachments: [
        { messageId: row.id, part: logo.partId, contentId: 'logo@orig.example' },
        { messageId: row.id, part: pdf.partId },
      ],
    };
    expect((await call('POST', '/api/mail/send', body)).status).toBe(200);
    const mail = (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail;
    expect(mail.attachments).toEqual([
      expect.objectContaining({
        contentType: 'image/png',
        contentDisposition: 'inline',
        cid: 'logo@orig.example',
      }),
      expect.objectContaining({ filename: 'facture.pdf', contentType: 'application/pdf' }),
    ]);
    expect(String(mail.html)).toContain('src="cid:logo@orig.example"');
    // The reference to a part the original did not carry is not sent as a broken image.
    expect(String(mail.html)).not.toContain('missing@orig.example');

    const saved = await json(call('POST', '/api/mail/draft', { ...body, to: undefined }));
    const parsed = await parseMessage(rawOf(saved.uid));
    expect(parsed.attachments).toEqual([
      expect.objectContaining({
        contentType: 'image/png',
        contentId: 'logo@orig.example',
        disposition: 'inline',
      }),
      expect.objectContaining({
        contentType: 'application/pdf',
        filename: 'facture.pdf',
        disposition: 'attachment',
      }),
    ]);
    expect(parsed.html).toContain('cid:logo@orig.example');
  });

  const rawOf = (uid: number | null, folder = 'Drafts') =>
    Buffer.from(deps.engine.messages(accountId, folder).find((m) => m.uid === uid)?.raw ?? []);
});

describe('mailSend.sendReaction', () => {
  beforeEach(() => withPlannedCalls(deps));

  it('sends an RFC 9078 reaction to the author once, and refuses the same emoji again', async () => {
    const target = deps.sendTables.addMessage(accountId, { thread_references: '<a@x>' });
    const res = await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '👍' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, emoji: '👍' });
    const raw = Buffer.from(
      (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.raw as Buffer,
    ).toString('latin1');
    expect(raw).toMatch(/Content-Disposition: reaction/);
    expect(raw).toMatch(/text\/vnd\.google\.email-reaction\+json/);
    expect(raw).toMatch(new RegExp(`In-Reply-To: ${target.message_id}`));
    expect(
      ((deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.envelope as { to: string[] }).to,
    ).toEqual(['bob@example.org']);
    const again = await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '👍' });
    expect(again.status).toBe(409);
  });

  it('appends no Sent copy when the server files it itself (Gmail through its own SMTP)', async () => {
    await deps.mailAccounts.store.update(USER, accountId, {
      imap_host: 'imap.gmail.com',
      smtp_host: 'smtp.gmail.com',
    } as never);
    const target = deps.sendTables.addMessage(accountId, { thread_references: '<a@x>' });
    const sentBefore = deps.engine.messages(accountId, 'Sent').length;
    const res = await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '👍' });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(deps.smtp.sent).toHaveLength(1));
    expect(deps.engine.calls.filter((c) => c.method === 'append')).toEqual([]);
    expect(deps.engine.messages(accountId, 'Sent')).toHaveLength(sentBefore);
  });

  it('frees the reaction when the send fails, so the same emoji can be sent again', async () => {
    const target = deps.sendTables.addMessage(accountId, { thread_references: '<a@x>' });
    deps.smtp.failWith = new Error('connection refused');
    const failed = await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '👍' });
    expect(failed.status).toBe(500);
    deps.smtp.failWith = null;
    const again = await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '👍' });
    expect(again.status).toBe(200);
  });

  it('checks the emoji and who may react', async () => {
    const target = deps.sendTables.addMessage(accountId, { to_addresses: [{ email: 'someone@else.org' }] });
    expect(
      await (await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: 'hi' })).json(),
    ).toEqual({
      error: 'emoji must be a single emoji',
      code: 'invalid_emoji',
    });
    const res = await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '🎉' });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: 'not_a_recipient' });
  });
});

describe('read receipts', () => {
  const asking = (extra = '') =>
    Buffer.from(
      `Message-ID: <rr@x>\r\nFrom: Bob <bob@example.org>\r\nReturn-Path: <bob@example.org>\r\nDisposition-Notification-To: bob@example.org\r\nSubject: Hi\r\n${extra}\r\nbody\r\n`,
    );
  function seed(raw: Buffer) {
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<rr@x>', raw });
    return deps.sendTables.addMessage(accountId, { uid, message_id: '<rr@x>' });
  }

  it('says none without asking the server when the user never answers', async () => {
    deps.sendTables.prefs.set(USER, { readReceiptReply: 'never' });
    const row = seed(asking());
    expect(await (await call('GET', `/api/mail/messages/${row.id}/receipt`)).json()).toEqual({
      status: 'none',
      mode: 'never',
    });
  });

  it('answers 502 when the headers cannot be read', async () => {
    withFailingReads(deps);
    const row = seed(asking());
    expect((await call('GET', `/api/mail/messages/${row.id}/receipt`)).status).toBe(502);
  });

  it('assesses the request and sends the MDN after storing $MDNSent', async () => {
    withPlannedCalls(deps);
    const row = seed(asking());
    expect(await (await call('GET', `/api/mail/messages/${row.id}/receipt`)).json()).toEqual({
      status: 'ok',
      mode: 'ask',
      address: 'bob@example.org',
    });
    const sent = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(await sent.json()).toEqual({ status: 'sent' });
    const flags = deps.engine.messages(accountId, 'INBOX').find((m) => m.uid === row.uid)?.flags;
    expect(flags?.has('$MDNSent')).toBe(true);
    const raw = Buffer.from(
      (deps.smtp.sent[0] as (typeof deps.smtp.sent)[number]).mail.raw as Buffer,
    ).toString('latin1');
    expect(raw).toMatch(/multipart\/report; report-type=disposition-notification/);
    expect(raw).toMatch(/Disposition: manual-action\/MDN-sent-manually; displayed/);
  });

  it('asks for a confirmation when Return-Path differs, and blocks list mail', async () => {
    withPlannedCalls(deps);
    const row = seed(
      Buffer.from(asking().toString().replace('Return-Path: <bob@example.org>', 'Return-Path: <x@y.z>')),
    );
    const res = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ status: 'confirm', reason: 'return_path_mismatch' });
    const list = seed(asking('List-Id: <l.example.org>\r\n'));
    expect(await (await call('GET', `/api/mail/messages/${list.id}/receipt`)).json()).toMatchObject({
      status: 'blocked',
    });
    expect((await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'nope' })).status).toBe(400);
  });

  it('stores $MDNSent first: if the server refuses it nothing is sent', async () => {
    withPlannedCalls(deps);
    const row = seed(asking());
    deps.engine.failNext('setFlags');
    const res = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(res.status).toBe(502);
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('takes $MDNSent back when the send fails, so the user can try again', async () => {
    withPlannedCalls(deps);
    const row = seed(asking());
    deps.smtp.failWith = new Error('connection refused');
    const flags = () => deps.engine.messages(accountId, 'INBOX').find((m) => m.uid === row.uid)?.flags;
    const res = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Could not send the read receipt.' });
    expect(flags()?.has('$MDNSent')).toBe(false);
    deps.smtp.failWith = null;
    const again = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(await again.json()).toEqual({ status: 'sent' });
  });

  it('says done, and sends nothing, for a message another client already answered (server flag only)', async () => {
    withPlannedCalls(deps);
    const row = seed(asking());
    deps.engine
      .messages(accountId, 'INBOX')
      .find((m) => m.uid === row.uid)
      ?.flags.add('$MDNSent');
    expect(row.flags).not.toContain('$MDNSent');
    expect(await (await call('GET', `/api/mail/messages/${row.id}/receipt`)).json()).toMatchObject({
      status: 'done',
    });
    const res = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(await res.json()).toEqual({ status: 'done' });
    expect(deps.smtp.sent).toHaveLength(0);
  });

  // The spec reads the flags from the mail server ("answered here or in another client"), never from the
  // synced row: a second answer before the next sync must not go out again.
  it('never answers twice, even before the synced row shows $MDNSent', async () => {
    withPlannedCalls(deps);
    const row = seed(asking());
    await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    deps.smtp.sent.length = 0;
    const again = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(await again.json()).toEqual({ status: 'done' });
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('answers 409 when the message on the server is not the one the row describes', async () => {
    withPlannedCalls(deps);
    const row = seed(asking());
    row.message_id = '<someone-else@x>';
    const res = await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'This message changed on the mail server. Refresh the folder and try again.',
    });
    expect(deps.smtp.sent).toHaveLength(0);
  });
});

describe('signature images', () => {
  it('stores a PNG and serves it to its owner only', async () => {
    const res = await app.request('/api/signature-images', {
      method: 'POST',
      headers: { cookie, ...XRW, 'content-type': 'image/png' },
      body: PNG_1x1,
    });
    expect(res.status).toBe(201);
    const img = await json(res);
    expect(img).toMatchObject({ width: 1, height: 1, url: `/api/signature-images/${img.id}` });
    const get = await app.request(img.url, { headers: { cookie } });
    expect(get.status).toBe(200);
    expect(get.headers.get('content-type')).toBe('image/png');
    expect(get.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    deps.users.add('u2');
    const other = await loginCookie(deps, { userId: 'u2' });
    expect((await app.request(img.url, { headers: { cookie: other } })).status).toBe(404);
  });

  it('answers an empty upload as the old raw parser did: 415, not an image', async () => {
    const res = await app.request('/api/signature-images', {
      method: 'POST',
      headers: { cookie, ...XRW, 'content-type': 'image/png' },
      body: '',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'Use a PNG, JPEG, GIF or WebP image' });
  });

  it('refuses what is not a PNG, JPEG, GIF or WebP', async () => {
    const res = await app.request('/api/signature-images', {
      method: 'POST',
      headers: { cookie, ...XRW, 'content-type': 'image/svg+xml' },
      body: '<svg/>',
    });
    expect(res.status).toBe(415);
  });
});

describe('SMTP_DISABLED: every send refused, the transport never called', () => {
  const OFF = {
    error: 'Sending mail is turned off on this server (SMTP_DISABLED).',
    code: 'smtp_disabled',
  };
  const off = () => vi.stubEnv('SMTP_DISABLED', '1');
  afterEach(() => vi.unstubAllEnvs());

  async function refused(res: Response) {
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(OFF);
    expect(deps.smtp.sent).toHaveLength(0);
  }

  it('send, with or without the undo hold', async () => {
    off();
    await refused(await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'] }));
    await refused(await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], undoSeconds: 10 }));
    expect(deps.send.outbox.held.size).toBe(0);
  });

  it('a held send: "send now" is refused, and the end of the window sends nothing', async () => {
    const held = await json(call('POST', '/api/mail/send', { accountId, to: ['a@b.c'], undoSeconds: 10 }));
    off();
    await refused(await call('POST', `/api/mail/send/${held.pendingId}/now`));
    await deps.send.outbox.held.flush(1000);
    expect(deps.smtp.sent).toHaveLength(0);
    expect(await (await call('GET', `/api/mail/send/${held.pendingId}`)).json()).toEqual({
      status: 'failed',
      ...OFF,
    });
  });

  it('reaction', async () => {
    withPlannedCalls(deps);
    const target = deps.sendTables.addMessage(accountId, { thread_references: '<a@x>' });
    off();
    await refused(await call('POST', '/api/mail/send/reaction', { messageId: target.id, emoji: '👍' }));
  });

  it('read receipt: send refused before $MDNSent is stored; ignore still works', async () => {
    withPlannedCalls(deps);
    const raw = Buffer.from(
      'Message-ID: <rr@x>\r\nFrom: Bob <bob@example.org>\r\nReturn-Path: <bob@example.org>\r\nDisposition-Notification-To: bob@example.org\r\nSubject: Hi\r\n\r\nbody\r\n',
    );
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<rr@x>', raw });
    const row = deps.sendTables.addMessage(accountId, { uid, message_id: '<rr@x>' });
    off();
    await refused(await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'send' }));
    const flags = () => deps.engine.messages(accountId, 'INBOX').find((m) => m.uid === uid)?.flags;
    expect(flags()?.has('$MDNSent')).toBe(false);
    expect(
      await (await call('POST', `/api/mail/messages/${row.id}/receipt`, { action: 'ignore' })).json(),
    ).toEqual({ status: 'ignored' });
  });

  it('scheduled: a malformed id is 404 before any check, even while sending is off', async () => {
    off();
    for (const [method, path] of [
      ['POST', '/api/mail/scheduled/nope/hold'],
      ['PUT', '/api/mail/scheduled/nope'],
      ['POST', '/api/mail/scheduled/nope/send-now'],
    ] as const) {
      const res = await call(method, path, {});
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: 'Scheduled message not found' });
    }
  });

  it('scheduled attachment: a malformed id is a missing message, whatever the index', async () => {
    for (const path of ['/api/mail/scheduled/nope/attachments/0', '/api/mail/scheduled/nope/attachments/x']) {
      const res = await call('GET', path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: 'Scheduled message not found' });
    }
  });

  it('scheduled: an update without its fields is refused before any lookup', async () => {
    const { updateScheduled } = await import('../send/scheduled.ts');
    const db = new Proxy(
      {},
      {
        get() {
          throw new Error('no lookup expected');
        },
      },
    );
    const a = await updateScheduled({ db } as never, USER, randomUUID(), {
      editToken: randomUUID(),
      version: 1,
    });
    expect(a).toMatchObject({ status: 400, body: { error: 'accountId and to required' } });
  });

  it('scheduled: create, send now, resume and send anyway', async () => {
    off();
    const id = randomUUID();
    await refused(
      await call('POST', '/api/mail/scheduled', {
        accountId,
        to: ['a@b.c'],
        sendAt: Date.now() + 3_600_000,
        clientKey: randomUUID(),
      }),
    );
    for (const action of ['send-now', 'resume', 'send-anyway'])
      await refused(await call('POST', `/api/mail/scheduled/${id}/${action}`, { confirm: true }));
  });

  it('the SMTP connector refuses before any lookup, whatever route reaches it', async () => {
    const { smtpConnector } = await import('../send/sending.ts');
    const store = {
      connectionPolicy: vi.fn(async () => ({
        allowInsecureTls: false,
        allowPrivateHosts: false,
        allowNonstandardPorts: false,
      })),
    };
    off();
    const connect = smtpConnector(store as never, 'k'.repeat(64), {}, deps.log);
    await expect(connect({ smtp_host: 'smtp.example.test' } as never)).rejects.toMatchObject({
      status: 503,
      code: 'smtp_disabled',
    });
    expect(store.connectionPolicy).not.toHaveBeenCalled();
  });
});

describe('messages in memory', () => {
  beforeEach(() => {
    // the shares of a machine of 3 GB or more, whatever this one has
    const MB = 1024 * 1024;
    deps.send.memory = new SharedBudget({ what: 'test', perOwner: 100 * MB, total: 300 * MB });
  });

  const big = () => ({
    accountId,
    to: ['a@b.c'],
    undoSeconds: 10,
    attachments: [
      { filename: 'f.bin', content: Buffer.alloc(24 * 1024 * 1024).toString('base64'), contentType: 'x/y' },
    ],
  });

  it('holds four messages with 24 MB each for a user, refuses the fifth, and frees them on undo', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await call('POST', '/api/mail/send', big());
      expect(res.status).toBe(202);
      ids.push((await json(res)).pendingId);
    }
    const refused = await call('POST', '/api/mail/send', big());
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('30');
    expect(await refused.json()).toMatchObject({ code: 'rate_limited' });
    // a message without files still goes, and so do those of somebody else
    expect((await call('POST', '/api/mail/send', { accountId, to: ['a@b.c'] })).status).toBe(200);
    deps.send.memory.lease('someone else').add(50 * 1024 * 1024);
    for (const id of ids) await call('POST', `/api/mail/send/${id}/cancel`);
    expect(deps.send.memory.heldBy(USER)).toBe(0);
  }, 30_000);

  it('gives the memory back after a send, a failed one and a refused one', async () => {
    const small = { accountId, to: ['a@b.c'], body: 'hello' };
    expect((await call('POST', '/api/mail/send', small)).status).toBe(200);
    expect((await call('POST', '/api/mail/send', { ...small, accountId: randomUUID() })).status).toBe(404);
    expect((await call('POST', '/api/mail/send', { ...small, uploadedAttachments: ['x'] })).status).toBe(404);
    expect(deps.send.memory.heldBy()).toBe(0);
  });
});
