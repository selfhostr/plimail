// One lab mailbox per test, added to Plimail as a mail account, and what the tests need to read the IMAP
// server back: where a message is (by Message-ID) and with which flags. The server is the truth here, not
// the API and not the page.
import { randomBytes } from 'node:crypto';
import { connect, lab, labUser } from '@plimail/lab';
import type { APIRequestContext } from '@playwright/test';

type ImapFlow = Awaited<ReturnType<typeof connect>>;

export type Mail = {
  subject: string;
  messageId: string;
  raw: Buffer;
};

export type MailInput = {
  subject: string;
  from?: string;
  to: string;
  text?: string;
  html?: string;
  date?: Date;
};

/** A message with a Message-ID of its own, CRLF line ends, UTF-8 bodies. */
export function buildMail(input: MailInput): Mail {
  const messageId = `<web-e2e-${randomBytes(6).toString('hex')}@plimail.test>`;
  const head = [
    `From: ${input.from ?? 'Alice Martin <alice@example.test>'}`,
    `To: ${input.to}`,
    `Subject: =?UTF-8?B?${Buffer.from(input.subject, 'utf8').toString('base64')}?=`,
    `Date: ${(input.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];
  let body: string[];
  if (input.html !== undefined) {
    const boundary = `b-${randomBytes(6).toString('hex')}`;
    body = [
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(input.text ?? input.subject),
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(input.html),
      `--${boundary}--`,
      '',
    ];
  } else {
    body = [
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(input.text ?? input.subject),
      '',
    ];
  }
  return { subject: input.subject, messageId, raw: Buffer.from([...head, ...body].join('\r\n'), 'utf8') };
}

function b64(text: string): string {
  return (
    Buffer.from(text, 'utf8')
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? ''
  );
}

export type Located = { folder: string; uid: number; flags: string[] };

type ListedMessage = { id: string; message_id: string | null; folder: string };

export class Mailbox {
  readonly user: string;
  readonly address: string;
  accountId = '';
  readonly #http: APIRequestContext;
  readonly #dispose: () => Promise<void>;

  constructor(http: APIRequestContext) {
    const u = labUser('webe2e');
    this.user = u.user;
    this.address = `${u.user}@plimail.test`;
    this.#http = http;
    this.#dispose = () => u.dispose();
  }

  mail(input: Omit<MailInput, 'to'>): Mail {
    return buildMail({ ...input, to: this.address });
  }

  /** A second IMAP client, straight to Dovecot: another mail app of the same person. */
  async imap<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = await connect({ user: this.user });
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async append(folder: string, mail: Mail, flags: string[] = []): Promise<void> {
    await this.imap(async (c) => {
      await c.append(folder, mail.raw, flags);
    });
  }

  /** Adds the mailbox to Plimail as an account of the signed-in user. */
  async addAccount(): Promise<void> {
    const res = await this.#http.post('/api/accounts', {
      data: {
        name: 'Labo',
        sender_name: 'Testeur E2E',
        email_address: this.address,
        imap_host: lab.host,
        imap_port: lab.imap.port,
        smtp_host: lab.host,
        smtp_port: lab.smtp.port,
        smtp_tls: 'none',
        auth_user: this.user,
        auth_pass: lab.password,
      },
    });
    if (!res.ok()) throw new Error(`account creation: ${res.status()} ${await res.text()}`);
    this.accountId = ((await res.json()) as { id: string }).id;
  }

  /** Every copy of the message on the server, in every folder, with its flags. */
  async locate(messageId: string): Promise<Located[]> {
    return this.imap(async (c) => {
      const found: Located[] = [];
      for (const box of await c.list()) {
        const lock = await c.getMailboxLock(box.path, { readOnly: true });
        try {
          const uids = await c.search({ header: { 'message-id': messageId } }, { uid: true });
          for (const uid of uids || []) {
            const msg = await c.fetchOne(String(uid), { flags: true }, { uid: true });
            found.push({ folder: box.path, uid, flags: msg ? [...(msg.flags ?? [])].sort() : [] });
          }
        } finally {
          lock.release();
        }
      }
      return found;
    });
  }

  /** Number of messages in each folder, as the server counts them. */
  async counts(): Promise<Record<string, number>> {
    return this.imap(async (c) => {
      const out: Record<string, number> = {};
      for (const box of await c.list()) {
        out[box.path] = (await c.status(box.path, { messages: true })).messages ?? 0;
      }
      return out;
    });
  }

  /** The API's messages of a folder of this account. */
  async listed(folder = 'INBOX'): Promise<ListedMessage[]> {
    const res = await this.#http.get('/api/mail/messages', {
      params: { accountId: this.accountId, folder, limit: '200' },
    });
    if (!res.ok()) return [];
    return ((await res.json()) as { messages: ListedMessage[] }).messages;
  }

  /**
   * Waits until the API lists every message in `folder`, nudging a sync every 5 s, and returns their API
   * ids in the same order.
   */
  async waitListed(mails: Mail[], folder = 'INBOX', timeoutMs = 60_000): Promise<string[]> {
    const deadline = Date.now() + timeoutMs;
    let lastSync = 0;
    let missing = mails.map((m) => m.messageId);
    while (Date.now() < deadline) {
      if (Date.now() - lastSync > 5_000) {
        await this.#http.post('/api/mail/sync', { data: { accountId: this.accountId } });
        lastSync = Date.now();
      }
      const rows = await this.listed(folder);
      const byMessageId = new Map(rows.map((r) => [r.message_id, r.id]));
      missing = mails.map((m) => m.messageId).filter((id) => !byMessageId.has(id));
      if (missing.length === 0) return mails.map((m) => byMessageId.get(m.messageId) as string);
      await new Promise((done) => setTimeout(done, 500));
    }
    throw new Error(`after ${timeoutMs} ms the API does not list ${missing.join(', ')} in ${folder}`);
  }

  async dispose(): Promise<void> {
    if (this.accountId) {
      await this.#http.delete(`/api/accounts/${this.accountId}`).catch(() => {});
    }
    await this.#dispose();
  }
}
