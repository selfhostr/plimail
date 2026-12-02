import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { createTransport } from 'nodemailer';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connect, lab, labUser, mailpit, messageCount, OtherClient, seed, toxiproxy } from '../src/index.ts';

// Every test works on a mailbox and a proxy of its own (labUser, createProxy), so a run never sees what
// another run, or another test file, left behind. Mailpit has no such thing: its messages are told apart
// by a subject of their own, and its chaos mode (global to the server) is switched on only inside the one
// test that needs it and always switched off again.
const basic = labUser('lab-basic');
const idle = labUser('lab-idle');
const flagging = labUser('lab-flag');
const seeded = labUser('lab-seed');
const seedAgain = labUser('lab-again');
const leases = [basic, idle, flagging, seeded, seedAgain];
let proxy: toxiproxy.LabProxy;

beforeAll(async () => {
  proxy = await toxiproxy.createProxy('lab');
});

afterEach(async () => {
  await proxy.heal();
});

afterAll(async () => {
  await proxy.remove().catch(() => {});
  await Promise.all(leases.map((l) => l.dispose()));
});

describe('dovecot', () => {
  it('logs in on 1143 with the capabilities the engine needs', async () => {
    const client = await connect({ user: basic.user });
    try {
      for (const cap of ['IDLE', 'CONDSTORE', 'QRESYNC', 'MOVE', 'SPECIAL-USE']) {
        expect(client.capabilities.has(cap), cap).toBe(true);
      }
      const special = new Map((await client.list()).map((m) => [m.path, m.specialUse]));
      for (const [folder, attr] of Object.entries(lab.specialUse)) expect(special.get(folder)).toBe(attr);
    } finally {
      await client.logout();
    }
  });

  it('rejects a wrong password', async () => {
    // any user name logs in with the lab password (labUser): only the password can be wrong
    await expect(connect({ user: 'nobody', password: 'wrong' })).rejects.toThrow();
  });

  it('logs in through toxiproxy on 1144', async () => {
    const client = await connect({ user: basic.user, port: proxy.port });
    try {
      expect(client.usable).toBe(true);
      await client.noop();
    } finally {
      await client.logout();
    }
  });

  it('IDLE notifies a new APPEND from another client', async () => {
    const client = await connect({ user: idle.user });
    const other = await OtherClient.open({ user: idle.user });
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const exists = new Promise<number>((resolve) => client.once('exists', (e) => resolve(e.count)));
        const idle = client.idle();
        await new Promise((r) => setTimeout(r, 500));
        await other.add('INBOX', 'Subject: idle\r\nMessage-ID: <idle@lab.test>\r\n\r\nhi\r\n');
        const count = await Promise.race([
          exists,
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no EXISTS within 10 s')), 10_000)),
        ]);
        expect(count).toBeGreaterThanOrEqual(1);
        client.close();
        await idle.catch(() => {});
      } finally {
        lock.release();
      }
    } finally {
      await other.close();
    }
  });

  it('the other client can flag, move and expunge by UID', async () => {
    const other = await OtherClient.open({ user: flagging.user });
    const client = await connect({ user: flagging.user });
    try {
      const uid = await other.add('INBOX', 'Subject: x\r\nMessage-ID: <x@lab.test>\r\n\r\nx\r\n');
      await other.flag('INBOX', uid, ['\\Seen']);
      const lock = await client.getMailboxLock('INBOX');
      try {
        const seen = await client.fetchOne(String(uid), { flags: true }, { uid: true });
        expect(seen && [...(seen.flags ?? [])].includes('\\Seen')).toBe(true);
      } finally {
        lock.release();
      }
      const moved = await other.move('INBOX', uid, 'Archive');
      expect(moved).toBeTypeOf('number');
      await other.expunge('Archive', moved as number);
      expect(await messageCount(client, 'Archive')).toBe(0);
    } finally {
      await client.logout();
      await other.close();
    }
  });
});

describe('seed', () => {
  it('lands the expected counts, with 8-bit bytes intact', async () => {
    const res = await seed({ user: seeded.user, bulk: 200 });
    expect(res).toEqual({ inbox: 7, bulk: 200 });
    const client = await connect({ user: seeded.user });
    try {
      expect(await messageCount(client, 'INBOX')).toBe(7);
      expect(await messageCount(client, lab.bulkFolder)).toBe(200);
      const lock = await client.getMailboxLock('INBOX');
      try {
        const msg = await client.fetchOne('*', { size: true }, {});
        expect(msg ? msg.size : 0).toBeGreaterThan(5 * 1024 * 1024);
        const found = await client.search(
          { header: { 'message-id': 'raw8bit-header@lab.test' } },
          { uid: true },
        );
        const uid = found ? found[0] : undefined;
        expect(uid).toBeTypeOf('number');
        const { content } = await client.download(String(uid), undefined, { uid: true });
        if (!content) throw new Error('no content');
        const chunks: Buffer[] = [];
        for await (const c of content) chunks.push(c as Buffer);
        // the raw 0xE9 of "Café" in the header must not have been rewritten
        expect(Buffer.concat(chunks).includes(Buffer.from([0x43, 0x61, 0x66, 0xe9]))).toBe(true);
      } finally {
        lock.release();
      }
    } finally {
      await client.logout();
    }
  });

  it('is idempotent', async () => {
    await seed({ user: seedAgain.user, bulk: 10 });
    const res = await seed({ user: seedAgain.user, bulk: 10 });
    expect(res).toEqual({ inbox: 7, bulk: 10 });
    const client = await connect({ user: seedAgain.user });
    try {
      expect(await messageCount(client, 'INBOX')).toBe(7);
    } finally {
      await client.logout();
    }
  });
});

describe('toxiproxy', () => {
  it('cut drops the session and refuses new ones until healed', async () => {
    const client = await connect({ user: basic.user, port: proxy.port });
    const closed = new Promise<void>((r) => client.once('close', () => r()));
    await proxy.cut();
    await closed;
    await expect(connect({ user: basic.user, port: proxy.port })).rejects.toThrow();
    await proxy.heal();
    const again = await connect({ user: basic.user, port: proxy.port });
    await again.logout();
  });

  it('latency slows commands down', async () => {
    const client = await connect({ user: basic.user, port: proxy.port });
    try {
      await proxy.latency(300);
      const t = Date.now();
      await client.noop();
      expect(Date.now() - t).toBeGreaterThanOrEqual(500);
    } finally {
      await proxy.heal();
      await client.logout();
    }
  });

  it('hang keeps the socket open but answers nothing', async () => {
    const socket = createConnection({ host: lab.host, port: proxy.port });
    await new Promise<void>((r) => socket.once('data', () => r())); // greeting
    await proxy.hang();
    let got = false;
    socket.on('data', () => {
      got = true;
    });
    socket.write('a NOOP\r\n');
    await new Promise((r) => setTimeout(r, 1500));
    expect(got).toBe(false);
    expect(socket.destroyed).toBe(false);
    socket.destroy();
  });
});

describe('mailpit', () => {
  const smtp = () => createTransport({ host: lab.host, port: lab.smtp.port, secure: false, ignoreTLS: true });
  const mail = (subject: string) => ({
    from: 'a@lab.test',
    to: `${basic.user}@lab.test`,
    subject,
    text: 'hello',
  });
  const mine = async (subject: string) => (await mailpit.messages()).filter((m) => m.Subject === subject);

  it('receives a mail over SMTP and the API sees it', () =>
    mailpit.exclusive(async () => {
      const subject = `lab ping ${randomBytes(4).toString('hex')}`;
      await smtp().sendMail(mail(subject));
      const found = await mine(subject);
      expect(found).toHaveLength(1);
      expect(found[0]?.To[0]?.Address).toBe(`${basic.user}@lab.test`);
    }));

  it('chaos makes SMTP answer 421', () =>
    mailpit.exclusive(async () => {
      const refused = `lab chaos ${randomBytes(4).toString('hex')}`;
      const accepted = `lab chaos ok ${randomBytes(4).toString('hex')}`;
      try {
        await mailpit.chaos(421);
        await expect(smtp().sendMail(mail(refused))).rejects.toMatchObject({ responseCode: 421 });
      } finally {
        await mailpit.resetChaos();
      }
      expect(await mine(refused)).toHaveLength(0);
      await smtp().sendMail(mail(accepted));
      expect(await mine(accepted)).toHaveLength(1);
    }));
});
