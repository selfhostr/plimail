import { encrypt } from '@plimail/core';
import { SendError } from '@plimail/smtp';
import { describe, expect, it, vi } from 'vitest';
import { TEST_ENCRYPTION_KEY } from '../testing.ts';
import {
  deleteSentDraft,
  markHandled,
  resolveForwarded,
  type SendServices,
  smtpConnector,
} from './sending.ts';
import type { SendStore } from './store.ts';

const quiet = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() });
const ACCOUNT = '11111111-1111-4111-8111-111111111111';

describe('smtpConnector: host resolution timeout (INV-18)', () => {
  it('answers 502 when the resolver never answers', async () => {
    const connect = smtpConnector(
      {
        connectionPolicy: async () => ({
          allowInsecureTls: false,
          allowPrivateHosts: false,
          allowNonstandardPorts: false,
        }),
      } as unknown as SendStore,
      TEST_ENCRYPTION_KEY,
      {},
      quiet() as never,
      { lookup: () => new Promise(() => {}), resolveTimeoutMs: 20 },
    );
    await expect(
      connect({
        id: ACCOUNT,
        email_address: 'a@example.test',
        smtp_host: 'smtp.example.test',
        smtp_port: 587,
        smtp_tls: 'STARTTLS',
        auth_user: 'a',
        auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY),
      } as never),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe('smtpConnector: the admin connection policy', () => {
  const policy = (over: Partial<Record<string, boolean>> = {}) => ({
    allowInsecureTls: false,
    allowPrivateHosts: false,
    allowNonstandardPorts: false,
    ...over,
  });
  const connector = (p: ReturnType<typeof policy>) =>
    smtpConnector(
      { connectionPolicy: async () => p } as unknown as SendStore,
      TEST_ENCRYPTION_KEY,
      {},
      quiet() as never,
    );
  const account = (over: Record<string, unknown> = {}) =>
    ({
      id: ACCOUNT,
      email_address: 'a@example.test',
      smtp_host: '10.0.0.5',
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      auth_user: 'a',
      auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY),
      ...over,
    }) as never;

  it('refuses a private SMTP address unless the admin allowed private hosts', async () => {
    for (const host of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '::1', 'localhost']) {
      await expect(connector(policy())(account({ smtp_host: host })), host).rejects.toMatchObject({
        status: 403,
        hostRefused: true,
        message: expect.stringContaining('private network'),
      });
    }
    await expect(connector(policy({ allowPrivateHosts: true }))(account())).resolves.toBeTypeOf('function');
  });

  it('refuses a port outside 25, 465 and 587 unless the admin allowed other ports', async () => {
    await expect(
      connector(policy())(account({ smtp_port: 6379, smtp_host: '93.184.216.34' })),
    ).rejects.toMatchObject({
      status: 403,
      hostRefused: true,
      message: expect.stringContaining('port'),
    });
    await expect(
      connector(policy({ allowNonstandardPorts: true }))(
        account({ smtp_port: 2525, smtp_host: '93.184.216.34' }),
      ),
    ).resolves.toBeTypeOf('function');
  });

  it('refuses plain-text SMTP unless insecure TLS is allowed, before any lookup', async () => {
    await expect(
      connector(policy())(account({ smtp_tls: 'none', smtp_host: '93.184.216.34' })),
    ).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('Plain-text'),
    });
  });

  it('answers 400 for an account without an SMTP server, and 502 for a password it cannot decrypt', async () => {
    await expect(connector(policy())(account({ smtp_host: '  ' }))).rejects.toMatchObject({ status: 400 });
    await expect(
      connector(policy({ allowPrivateHosts: true }))(account({ auth_pass: 'enc:v1:garbage' })),
    ).rejects.toBeInstanceOf(SendError);
  });

  it('answers 502 when the name does not resolve, without saying why', async () => {
    await expect(connector(policy())(account({ smtp_host: 'no-such-host.invalid' }))).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('Could not connect'),
    });
  });
});

describe('deleteSentDraft: a draft is expunged only when every check holds (INV-01)', () => {
  const setup = (over: Partial<Record<string, unknown>> = {}) => {
    const store = {
      account: vi.fn(async () => ({ id: ACCOUNT })),
      isDraftsFolder: vi.fn(async () => true),
      rowMessageId: vi.fn(async () => '<d@x>'),
      rowSnippet: vi.fn(async (): Promise<string | null> => 'Hello'),
      deleteRow: vi.fn(async () => {}),
      ...over,
    };
    const mailbox = { removeIfMessageId: vi.fn(async () => 'removed' as string) };
    const push = vi.fn();
    const log = quiet();
    const run = (draft: Record<string, unknown>) =>
      deleteSentDraft(store as never, mailbox as never, push, log as never, 'u1', draft as never);
    return { store, mailbox, push, log, run };
  };
  const draft = { accountId: ACCOUNT, folder: 'Drafts', uid: 7 };

  it('removes the copy, the local row, and tells the tabs', async () => {
    const t = setup();
    await t.run(draft);
    expect(t.mailbox.removeIfMessageId).toHaveBeenCalledWith({
      accountId: ACCOUNT,
      folder: 'Drafts',
      uid: 7,
      messageId: '<d@x>',
    });
    expect(t.store.deleteRow).toHaveBeenCalledWith(ACCOUNT, 'Drafts', 7);
    expect(t.push).toHaveBeenCalledWith('u1', { type: 'drafts_changed', accountId: ACCOUNT });
  });

  it('keeps an encrypted draft unless the client says it read it', async () => {
    const t = setup({ rowSnippet: async () => '-----BEGIN PGP MESSAGE-----' });
    await t.run(draft);
    expect(t.mailbox.removeIfMessageId).not.toHaveBeenCalled();
    expect(t.store.deleteRow).not.toHaveBeenCalled();
    await t.run({ ...draft, encrypted: true });
    expect(t.store.deleteRow).toHaveBeenCalledWith(ACCOUNT, 'Drafts', 7);
  });

  it('keeps the draft when the UID now holds another message', async () => {
    const t = setup();
    t.mailbox.removeIfMessageId.mockResolvedValue('mismatch');
    await t.run(draft);
    expect(t.store.deleteRow).not.toHaveBeenCalled();
    expect(t.log.error).toHaveBeenCalled();
  });

  it('keeps it when the folder is not a Drafts folder, the account is not the user’s, or there is no Message-ID', async () => {
    for (const over of [
      { isDraftsFolder: async () => false },
      { account: async () => null },
      { rowMessageId: async () => null },
    ]) {
      const t = setup(over);
      await t.run(draft);
      expect(t.mailbox.removeIfMessageId).not.toHaveBeenCalled();
      expect(t.store.deleteRow).not.toHaveBeenCalled();
    }
  });

  it('keeps it when the pointer is not a single UID in a folder (a range, a list, a missing folder)', async () => {
    for (const bad of [
      { accountId: ACCOUNT, folder: 'Drafts', uid: '1:5' },
      { accountId: ACCOUNT, folder: 'Drafts', uid: [1, 2] },
      { accountId: ACCOUNT, uid: 7 },
    ]) {
      const t = setup();
      await t.run(bad);
      expect(t.mailbox.removeIfMessageId).not.toHaveBeenCalled();
    }
  });

  it('does nothing, and logs nothing, for no pointer at all', async () => {
    const t = setup();
    await t.run({});
    expect(t.log.error).not.toHaveBeenCalled();
    expect(t.mailbox.removeIfMessageId).not.toHaveBeenCalled();
  });
});

describe('resolveForwarded', () => {
  const row = (attachments: unknown[] = []) => ({
    account_id: ACCOUNT,
    folder: 'INBOX',
    uid: 3,
    message_id: '<m@x>',
    uid_validity: null,
    subject: 'Fwd',
    attachments,
  });
  const svc = (store: Record<string, unknown>, mailbox: Record<string, unknown> = {}) =>
    ({ store, mailbox }) as unknown as SendServices;
  const none = { attachments: [], forwardedAttachments: [], forwardedMessages: [] };

  it('404s a message or a part that is not there, never fetching anything', async () => {
    const fetchPart = vi.fn();
    const s = svc({ message: async () => null }, { fetchPart });
    await expect(
      resolveForwarded(s, 'u1', { ...none, forwardedAttachments: [{ messageId: 'x', part: '2' }] }),
    ).rejects.toMatchObject({ status: 404, message: 'Forwarded message not found' });
    await expect(resolveForwarded(s, 'u1', { ...none, forwardedMessages: ['x'] })).rejects.toMatchObject({
      status: 404,
    });
    const s2 = svc({ message: async () => row([{ partId: '1', size: 5 }]) }, { fetchPart });
    await expect(
      resolveForwarded(s2, 'u1', { ...none, forwardedAttachments: [{ messageId: 'x', part: '9' }] }),
    ).rejects.toMatchObject({ status: 404, message: 'Attachment not found in message' });
    expect(fetchPart).not.toHaveBeenCalled();
  });

  it('sends an inline image of the quote under its Content-ID, though the attachment list does not hold it', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
    const fetchPart = vi.fn(async (_ref: unknown, part: string) =>
      part === '1.2'
        ? { data: new Uint8Array(png), contentType: 'image/png' }
        : { data: new Uint8Array(Buffer.from('%PDF-1.4')), contentType: 'application/pdf' },
    );
    const s = svc(
      { message: async () => row([{ partId: '2', size: 8, filename: 'facture.pdf' }]) },
      { fetchPart },
    );
    const out = await resolveForwarded(s, 'u1', {
      ...none,
      forwardedAttachments: [
        { messageId: 'x', part: '1.2', contentId: 'logo@orig' },
        { messageId: 'x', part: '2' },
      ],
    });
    expect(out.parts).toEqual([
      expect.objectContaining({
        filename: 'image.png',
        contentType: 'image/png',
        contentDisposition: 'inline',
        cid: 'logo@orig',
      }),
      { filename: 'facture.pdf', content: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' },
    ]);
    // A part named with a Content-ID that is not a picture goes as a plain file: nothing shows it broken.
    const notImage = await resolveForwarded(s, 'u1', {
      ...none,
      forwardedAttachments: [{ messageId: 'x', part: '2', contentId: 'x@y' }],
    });
    expect(notImage.parts[0]).not.toHaveProperty('cid');
    // Still counted in the 25 MB once fetched.
    const big = svc(
      { message: async () => row([]) },
      { fetchPart: async () => ({ data: new Uint8Array(26 * 1024 * 1024), contentType: 'image/png' }) },
    );
    await expect(
      resolveForwarded(big, 'u1', {
        ...none,
        forwardedAttachments: [{ messageId: 'x', part: '1.2', contentId: 'a@b' }],
      }),
    ).rejects.toMatchObject({ status: 400, message: 'Total attachment size exceeds 25 MB' });
  });

  it('refuses by the declared size before fetching a single byte (25 MB with the uploads)', async () => {
    const fetchPart = vi.fn();
    const s = svc(
      { message: async () => row([{ partId: '1', size: 26 * 1024 * 1024, filename: 'big.bin' }]) },
      { fetchPart },
    );
    await expect(
      resolveForwarded(s, 'u1', { ...none, forwardedAttachments: [{ messageId: 'x', part: '1' }] }),
    ).rejects.toMatchObject({ status: 400, message: 'Total attachment size exceeds 25 MB' });
    expect(fetchPart).not.toHaveBeenCalled();
  });

  it('answers 502 when the mail server cannot give the part or the message, and counts what it really got', async () => {
    const store = { message: async () => row([{ partId: '1', size: 1, filename: 'a.txt' }]) };
    await expect(
      resolveForwarded(svc(store, { fetchPart: async () => null }), 'u1', {
        ...none,
        forwardedAttachments: [{ messageId: 'x', part: '1' }],
      }),
    ).rejects.toMatchObject({ status: 502, message: 'Could not fetch attachment: a.txt' });
    await expect(
      resolveForwarded(
        svc(store, {
          fetchPart: async () => {
            throw new Error('connection lost');
          },
        }),
        'u1',
        { ...none, forwardedAttachments: [{ messageId: 'x', part: '1' }] },
      ),
    ).rejects.toMatchObject({ status: 502 });
    await expect(
      resolveForwarded(svc(store, { fetchRaw: async () => new Uint8Array() }), 'u1', {
        ...none,
        forwardedMessages: ['x'],
      }),
    ).rejects.toMatchObject({ status: 502, message: 'Could not fetch the forwarded message' });
    // A part that declared 1 byte but is huge still hits the cap.
    await expect(
      resolveForwarded(
        svc(store, {
          fetchPart: async () => ({ data: new Uint8Array(26 * 1024 * 1024), contentType: 'x/y' }),
        }),
        'u1',
        { ...none, forwardedAttachments: [{ messageId: 'x', part: '1' }] },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('refuses a whole message by the sizes of its stored attachments, before fetching its source', async () => {
    const fetchRaw = vi.fn();
    const big = row([
      { partId: '2', size: 20 * 1024 * 1024 },
      { partId: '3', size: 6 * 1024 * 1024 },
    ]);
    const s = svc({ message: async () => big }, { fetchRaw });
    for (const input of [
      { ...none, forwardedMessages: ['x'] },
      { ...none, forwardedAttachments: [{ messageId: 'x', part: 'rfc822' }] },
    ]) {
      await expect(resolveForwarded(s, 'u1', input)).rejects.toMatchObject({
        status: 400,
        message: 'Total attachment size exceeds 25 MB',
      });
    }
    // Two messages that each fit but not together: neither is fetched.
    const half = row([{ partId: '2', size: 13 * 1024 * 1024 }]);
    const ids = ['a', 'b'];
    await expect(
      resolveForwarded(svc({ message: async () => half }, { fetchRaw }), 'u1', {
        ...none,
        forwardedMessages: ids,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchRaw).not.toHaveBeenCalled();
    // A source larger than its floor still hits the cap as it arrives.
    const s2 = svc(
      { message: async () => row([{ partId: '2', size: 10 }]) },
      { fetchRaw: async () => new Uint8Array(26 * 1024 * 1024) },
    );
    await expect(resolveForwarded(s2, 'u1', { ...none, forwardedMessages: ['x'] })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('fetches the whole messages of one user one at a time, other users in parallel', async () => {
    let running = 0;
    let peak = 0;
    const fetchRaw = vi.fn(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 10));
      running -= 1;
      return new Uint8Array([65, 13, 10]);
    });
    const s = svc({ message: async () => row() }, { fetchRaw });
    const one = { ...none, forwardedMessages: ['x'] };
    await Promise.all([
      resolveForwarded(s, 'u1', one),
      resolveForwarded(s, 'u1', one),
      resolveForwarded(s, 'u1', one),
    ]);
    expect([fetchRaw.mock.calls.length, peak]).toEqual([3, 1]);
    // A failed fetch does not block the next one of the same user.
    const failing = svc(
      { message: async () => row() },
      {
        fetchRaw: async () => {
          throw new Error('gone');
        },
      },
    );
    await expect(resolveForwarded(failing, 'u1', one)).rejects.toMatchObject({ status: 502 });
    peak = 0;
    await Promise.all([resolveForwarded(s, 'u1', one), resolveForwarded(s, 'u2', one)]);
    expect(peak).toBe(2);
  });
});

describe('markHandled: the original of a reply or a forward', () => {
  const row = {
    id: 'm1',
    account_id: ACCOUNT,
    folder: 'INBOX',
    uid: 9,
    uid_validity: 1,
    message_id: '<o@x>',
  };
  const setup = (
    found: unknown,
    opts: { fail?: boolean; keeps?: boolean; stored?: boolean; refused?: boolean } = {},
  ) => {
    const flags: string[] = [];
    const rowFlags: Array<[string, string[]]> = [];
    const events: unknown[] = [];
    const store = {
      message: vi.fn(async () => found),
      addRowFlags: vi.fn(async (id: string, f: string[]) => void rowFlags.push([id, f])),
    } as unknown as SendStore;
    const add = (flag: string) => {
      if (opts.fail) throw new Error('imap down');
      flags.push(flag);
    };
    const mailbox = {
      addFlag: vi.fn(async (_ref: unknown, flag: string) => {
        if (opts.refused) throw new Error('flag not stored: the ref was refused (uidvalidity_changed)');
        if (opts.stored === false) return false;
        add(flag);
        return true;
      }),
      addKeyword: vi.fn(async (_ref: unknown, flag: string) => {
        if (opts.keeps === false) return false;
        add(flag);
        return true;
      }),
    } as unknown as Parameters<typeof markHandled>[1];
    const push = (_userId: string, event: unknown) => void events.push(event);
    return { store, mailbox, push, flags, rowFlags, events, log: quiet() };
  };
  const run = (t: ReturnType<typeof setup>, messageId: string, kind: 'reply' | 'replyAll' | 'forward') =>
    markHandled(t.store, t.mailbox, t.push, t.log as never, 'u', { messageId, kind });

  it('sets \\Answered for a reply, plus $ReplyAll for a reply to all, and $Forwarded for a forward', async () => {
    for (const [kind, want] of [
      ['reply', ['\\Answered']],
      ['replyAll', ['\\Answered', '$ReplyAll']],
      ['forward', ['$Forwarded']],
    ] as const) {
      const t = setup(row);
      await run(t, 'm1', kind);
      expect(t.flags).toEqual(want);
    }
  });

  it('writes the kept flags to the cached row and tells the clients in a message_flags event', async () => {
    const t = setup(row);
    await run(t, 'm1', 'replyAll');
    expect(t.rowFlags).toEqual([['m1', ['\\Answered', '$ReplyAll']]]);
    expect(t.events).toEqual([
      {
        type: 'message_flags',
        accountId: ACCOUNT,
        changes: [{ id: 'm1', is_answered: true, is_replied_all: true }],
      },
    ]);
    const f = setup(row);
    await run(f, 'm1', 'forward');
    expect(f.events).toEqual([
      { type: 'message_flags', accountId: ACCOUNT, changes: [{ id: 'm1', is_forwarded: true }] },
    ]);
  });

  it('a keyword the folder cannot keep (PERMANENTFLAGS) is neither cached nor announced', async () => {
    const fwd = setup(row, { keeps: false });
    await run(fwd, 'm1', 'forward');
    expect(fwd.rowFlags).toEqual([]);
    expect(fwd.events).toEqual([]);
    const all = setup(row, { keeps: false });
    await run(all, 'm1', 'replyAll');
    expect(all.rowFlags).toEqual([['m1', ['\\Answered']]]);
    expect(all.events).toEqual([
      { type: 'message_flags', accountId: ACCOUNT, changes: [{ id: 'm1', is_answered: true }] },
    ]);
  });

  it('caches and announces no \\Answered the engine did not store (stale UIDVALIDITY, gone message)', async () => {
    for (const opts of [{ refused: true }, { stored: false }]) {
      for (const kind of ['reply', 'replyAll'] as const) {
        const t = setup(row, opts);
        await expect(run(t, 'm1', kind)).resolves.toBeUndefined();
        expect(t.flags).toEqual([]);
        expect(t.rowFlags).toEqual([]);
        expect(t.events).toEqual([]);
      }
    }
  });

  it('leaves a message that is not the user’s alone, and never throws', async () => {
    const none = setup(null);
    await run(none, 'x', 'reply');
    expect(none.flags).toEqual([]);
    expect(none.events).toEqual([]);
    const down = setup(row, { fail: true });
    await expect(run(down, 'm1', 'reply')).resolves.toBeUndefined();
    expect(down.log.warn).toHaveBeenCalled();
    expect(down.rowFlags).toEqual([]);
    expect(down.events).toEqual([]);
  });
});
