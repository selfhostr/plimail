import { randomBytes } from 'node:crypto';
import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type BodyRef, createBodyService, type WithClient } from '../src/index.ts';

// A mailbox of this file's own. The run's disposable PostgreSQL comes from labSetup.ts.
const lease = labUser('body');
const USER = lease.user;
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

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), randomBytes(300)]);
const b64 = (b: Buffer) => b.toString('base64').replace(/.{76}/g, '$&\r\n');
const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const head = (id: string, subject: string) =>
  `Message-ID: <${id}>\r\nFrom: a@lab.test\r\nTo: b@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\n`;

describe.skipIf(!url)('body fetch on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let other: OtherClient;
  let accountId = '';
  let opened = 0;
  const withClient: WithClient = async (_a, fn) => {
    opened++;
    const client = await connect({ user: USER });
    try {
      return await fn(client);
    } finally {
      client.close();
    }
  };
  const svc = createBodyService({ db, withClient, log: { warn: vi.fn() } });

  const deliver = async (raw: string | Buffer): Promise<BodyRef> => {
    const uid = await other.add('INBOX', raw);
    const res = await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, snippet) VALUES ($1, $2, 'INBOX', 's', '') RETURNING id`,
      [accountId, uid],
    );
    return { id: res.rows[0].id, accountId, folder: 'INBOX', uid };
  };

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('body-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'u2', 'u2@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await other.close();
    await lease.dispose();
    await db.destroy();
  });

  it('turns the cid image of a nested multipart into a data: image and lists the real attachment', async () => {
    const pdf = randomBytes(2000);
    const raw =
      `${head(unique(), 'nested')}Content-Type: multipart/mixed; boundary="MIX"\r\n\r\n` +
      `--MIX\r\nContent-Type: multipart/related; boundary="REL"\r\n\r\n` +
      `--REL\r\nContent-Type: multipart/alternative; boundary="ALT"\r\n\r\n` +
      `--ALT\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello plain\r\n` +
      `--ALT\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <img src="cid:logo@lab"></p><script>x()</script>\r\n--ALT--\r\n` +
      `--REL\r\nContent-Type: image/png; name="logo.png"\r\nContent-ID: <logo@lab>\r\nContent-Disposition: inline\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(PNG)}\r\n--REL--\r\n` +
      `--MIX\r\nContent-Type: application/pdf; name="doc.pdf"\r\nContent-Disposition: attachment; filename="doc.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(pdf)}\r\n--MIX--\r\n`;
    const ref = await deliver(raw);
    const body = await svc.fetchBody(ref);
    expect(body.html).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`);
    expect(body.html).not.toContain('cid:');
    expect(body.html).not.toContain('<script');
    expect(body.snippet).toBe('Hello plain');
    expect(body.attachments).toEqual([
      {
        part: '2',
        filename: 'doc.pdf',
        type: 'application/pdf',
        encoding: 'base64',
        size: expect.any(Number),
        disposition: 'attachment',
      },
    ]);
  });

  it('decodes an ISO-8859-1 body by its declared charset', async () => {
    const raw = Buffer.concat([
      Buffer.from(
        `${head(unique(), 'latin')}Content-Type: text/plain; charset=ISO-8859-1\r\nContent-Transfer-Encoding: 8bit\r\n\r\n`,
      ),
      Buffer.from('Voilà un été très chaud: café, naïve, œuvre\r\n'.replace('œ', 'oe'), 'latin1'),
    ]);
    const ref = await deliver(raw);
    const body = await svc.fetchBody(ref);
    expect(body.text?.trim()).toBe('Voilà un été très chaud: café, naïve, oeuvre');
  });

  it('decodes a quoted-printable ISO-8859-1 HTML body', async () => {
    const raw = `${head(unique(), 'qp')}Content-Type: text/html; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>caf=E9 =E0 la cr=E8me</p>\r\n`;
    const body = await svc.fetchBody(await deliver(raw));
    expect(body.html).toContain('café à la crème');
  });

  it('streams a 5 MB attachment by its part id, byte for byte', async () => {
    const big = randomBytes(5 * 1024 * 1024);
    const raw =
      `${head(unique(), 'big')}Content-Type: multipart/mixed; boundary="B"\r\n\r\n` +
      `--B\r\nContent-Type: text/plain\r\n\r\nsee attached\r\n` +
      `--B\r\nContent-Type: application/octet-stream; name="big.bin"\r\nContent-Disposition: attachment; filename="big.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(big)}\r\n--B--\r\n`;
    const ref = await deliver(raw);
    const body = await svc.fetchBody(ref);
    expect(body.attachments.map((a) => a.part)).toEqual(['2']);
    const att = await svc.streamAttachment(ref, '2', body.attachments[0]);
    expect(att.contentType).toBe('application/octet-stream');
    const chunks: Buffer[] = [];
    for await (const c of att.stream) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).equals(big)).toBe(true);
  });

  it('shows an invitation that is the only body of the message', async () => {
    const ics =
      'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nSUMMARY:Kickoff\r\nDTSTART:20261201T140000Z\r\nLOCATION:Room 7\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    const ref = await deliver(
      `${head(unique(), 'invite')}Content-Type: text/calendar; charset=utf-8; method=REQUEST\r\n\r\n${ics}`,
    );
    const body = await svc.fetchBody(ref);
    expect(body.html).toContain('Kickoff');
    expect(body.html).toContain('Room 7');
    expect(body.text).toContain('When: ');
  });

  it('lists a forwarded message as one .eml with the files inside it', async () => {
    const raw =
      `${head(unique(), 'forward')}Content-Type: multipart/mixed; boundary="B"\r\n\r\n` +
      `--B\r\nContent-Type: text/plain\r\n\r\nsee the forward\r\n` +
      `--B\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment; filename="fwd.eml"\r\n\r\n` +
      `${head(unique(), 'inner')}Content-Type: multipart/mixed; boundary="I"\r\n\r\n` +
      `--I\r\nContent-Type: text/plain\r\n\r\ninner words\r\n` +
      `--I\r\nContent-Type: application/octet-stream; name="setup.exe"\r\nContent-Disposition: attachment; filename="setup.exe"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(randomBytes(50))}\r\n--I--\r\n` +
      `--B--\r\n`;
    const body = await svc.fetchBody(await deliver(raw));
    expect(body.text?.trim()).toBe('see the forward');
    expect(body.attachments).toHaveLength(1);
    expect(body.attachments[0]).toMatchObject({ filename: 'fwd.eml', type: 'message/rfc822' });
    expect(body.attachments[0]?.contains).toEqual([
      { filename: 'setup.exe', type: 'application/octet-stream' },
    ]);
  });

  it('serves a second open from the database without opening an IMAP connection', async () => {
    const ref = await deliver(`${head(unique(), 'twice')}Content-Type: text/plain\r\n\r\nonly once\r\n`);
    await svc.fetchBody(ref);
    const before = opened;
    const again = await svc.fetchBody(ref);
    expect(opened).toBe(before);
    expect(again.text?.trim()).toBe('only once');
  });
});
