import { describe, expect, it } from 'vitest';
import type { PushDeviceTarget } from './devices.ts';
import { fanOutToDevices, isTransient, mobileNewMailPayload, sendWithRetry } from './mobile.ts';
import { createNewMailNotifier } from './notify.ts';
import { MAX_PAYLOAD_JSON_BYTES } from './payload.ts';
import type { PushTarget } from './sender.ts';

const msg = (id: string, subject = 'Quarterly numbers', fromName: string | null = 'Ann') => ({
  id,
  subject,
  fromName,
  fromEmail: 'ann@example.org',
});

const http = (statusCode: number) => Object.assign(new Error(`HTTP ${statusCode}`), { statusCode });
const device = (id: string, previews = false): PushDeviceTarget => ({
  id,
  endpoint: `https://relay.test/push/${id}`,
  p256dh: 'k',
  auth: 'a',
  previews,
});
const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('mobileNewMailPayload', () => {
  it('carries no mail content by default: account, folder, count, latest message, badge', () => {
    const p = mobileNewMailPayload('acc', 'INBOX', [msg('m1'), msg('m2')], 2, false, 9);
    expect(p).toEqual({
      v: 1,
      type: 'new_mail',
      accountId: 'acc',
      folder: 'INBOX',
      count: 2,
      messageId: 'm2',
      unreadCount: 9,
    });
    expect(JSON.stringify(p)).not.toContain('Ann');
    expect(JSON.stringify(p)).not.toContain('Quarterly');
  });

  it('leaves the badge out when unknown', () => {
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, false)).not.toHaveProperty('unreadCount');
  });

  it('adds sender and subject only with previews, within the relay cap', () => {
    const p = mobileNewMailPayload('acc', 'Work/Clients', [msg('m1')], 1, true, 3);
    expect(p).toMatchObject({ from: 'Ann', subject: 'Quarterly numbers' });
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1', '', null)], 1, true)).toMatchObject({
      from: 'ann@example.org',
    });
    const huge = mobileNewMailPayload(
      'acc',
      'INBOX',
      [msg('m1', 'é'.repeat(5000), 'x'.repeat(5000))],
      1,
      true,
    );
    expect(bytes(JSON.stringify(huge))).toBeLessThanOrEqual(MAX_PAYLOAD_JSON_BYTES);
    expect(huge.subject?.endsWith('…')).toBe(true);
    expect(huge.from?.endsWith('…')).toBe(true);
  });

  it('adds the start of the text on one line, after the subject, only with previews', () => {
    const snippet = '  Hello Ann,\r\n\r\n  the numbers   are in. ';
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, true, 3, snippet)).toMatchObject({
      from: 'Ann',
      subject: 'Quarterly numbers',
      preview: 'Hello Ann, the numbers are in.',
    });
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, false, 3, snippet)).not.toHaveProperty(
      'preview',
    );
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, true, 3, null)).not.toHaveProperty('preview');
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, true, 3, ' \n ')).not.toHaveProperty(
      'preview',
    );
  });

  it('keeps the start of the text short and gives it up first when the payload is full', () => {
    const long = mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, true, 3, 'mot '.repeat(2000));
    expect(long.preview?.endsWith('…')).toBe(true);
    expect(bytes(long.preview ?? '')).toBeLessThanOrEqual(600);
    const full = mobileNewMailPayload('acc', 'INBOX', [msg('m1', 'é'.repeat(5000))], 1, true, 3, 'Hello');
    expect(full).not.toHaveProperty('preview');
    expect(bytes(JSON.stringify(full))).toBeLessThanOrEqual(MAX_PAYLOAD_JSON_BYTES);
  });
});

const net = (code: string) => Object.assign(new Error(code), { code });

describe('sendWithRetry', () => {
  it('retries a network error and a 503/504, then gives up with the last error', async () => {
    const slept: number[] = [];
    let calls = 0;
    const send = async () => {
      calls++;
      throw calls === 1 ? net('ECONNRESET') : http(503);
    };
    await expect(
      sendWithRetry(send, device('d1'), '{}', { delays: [1, 2], sleep: async (ms) => void slept.push(ms) }),
    ).rejects.toMatchObject({ statusCode: 503 });
    expect(calls).toBe(3);
    expect(slept).toEqual([1, 2]);
  });

  it('retries once by default', async () => {
    let calls = 0;
    const send = async () => {
      calls++;
      throw net('ETIMEDOUT');
    };
    await expect(sendWithRetry(send, device('d1'), '{}', { sleep: async () => {} })).rejects.toThrow();
    expect(calls).toBe(2);
  });

  it('never retries a relay 429 or 502, a refusal, or an error that is not a network one', async () => {
    for (const err of [
      http(429),
      http(502),
      http(500),
      http(410),
      new Error('bad key'),
      new TypeError('bug'),
    ]) {
      let calls = 0;
      const send = async () => {
        calls++;
        throw err;
      };
      await expect(
        sendWithRetry(send, device('d1'), '{}', { delays: [1, 1], sleep: async () => {} }),
      ).rejects.toBe(err);
      expect(calls, err.message).toBe(1);
    }
    expect(isTransient(Object.assign(new Error('x'), { name: 'PushEndpointRefused' }))).toBe(false);
    expect(isTransient(new Error('Socket timeout'))).toBe(true);
    expect(isTransient(http(504))).toBe(true);
  });

  it('succeeds after a transient failure', async () => {
    let calls = 0;
    const send = async () => {
      if (++calls === 1) throw net('ECONNREFUSED');
    };
    await sendWithRetry(send, device('d1'), '{}', { delays: [0], sleep: async () => {} });
    expect(calls).toBe(2);
  });
});

describe('fanOutToDevices', () => {
  it('drops the installs the relay says are gone, touches the delivered ones, logs the rest', async () => {
    const removed: string[][] = [];
    const touched: string[][] = [];
    const warns: unknown[] = [];
    const targets = [device('ok'), device('gone404'), device('gone410'), device('bad')];
    const status: Record<string, number> = { gone404: 404, gone410: 410, bad: 401 };
    await fanOutToDevices(
      {
        devices: {
          any: async () => true,
          targets: async () => targets,
          removeIds: async (ids) => void removed.push(ids),
          touch: async (ids) => void touched.push(ids),
        },
        send: async (t: PushTarget) => {
          const id = t.endpoint.split('/').pop() as string;
          if (status[id]) throw http(status[id] as number);
        },
        log: { warn: (o: unknown) => void warns.push(o), error: () => {} },
        retry: { delays: [], sleep: async () => {} },
      },
      'u1',
      () => '{}',
    );
    expect(removed.map((r) => r.sort())).toEqual([['gone404', 'gone410']]);
    expect(touched).toEqual([['ok']]);
    expect(warns).toHaveLength(1);
    expect(JSON.stringify(warns)).not.toContain('relay.test');
  });

  it('never throws, even when the store fails', async () => {
    const errors: unknown[] = [];
    await fanOutToDevices(
      {
        devices: {
          any: async () => true,
          targets: async () => {
            throw new Error('db down');
          },
          removeIds: async () => {},
          touch: async () => {},
        },
        send: async () => {},
        log: { warn: () => {}, error: (o: unknown) => void errors.push(o) },
      },
      'u1',
      () => '{}',
    );
    expect(errors).toHaveLength(1);
  });
});

describe('notifyNewMail with native app installs', () => {
  function setup(
    over: { muted?: boolean; folders?: string[]; webSubs?: number; snippet?: string | Error } = {},
  ) {
    const sent: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const devices = [device('quiet'), device('chatty', true)];
    const notifier = createNewMailNotifier({
      store: {
        list: async () =>
          Array.from({ length: over.webSubs ?? 0 }, (_, i) => ({
            id: i + 1,
            endpoint: `https://browser.test/${i}`,
            p256dh: 'k',
            auth: 'a',
          })),
        removeIds: async () => {},
        accountState: async () => ({
          userId: 'u1',
          muted: over.muted ?? false,
          enabled: true,
          folders: over.folders ?? ['INBOX'],
        }),
        unreadCount: async () => 4,
        snippet: async (id: string) => {
          if (over.snippet instanceof Error) throw over.snippet;
          return id === 'm1' ? (over.snippet ?? null) : null;
        },
      },
      devices: {
        any: async () => devices.length > 0,
        targets: async () => devices,
        removeIds: async () => {},
        touch: async () => {},
      },
      send: async (t, body) => void sent.push({ endpoint: t.endpoint, body: JSON.parse(body) }),
      log: { warn: () => {}, error: () => {} },
    });
    return { notifier, sent };
  }

  it('pushes the minimal payload to apps, previews only where asked, even without a browser', async () => {
    const { notifier, sent } = setup();
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    const byEndpoint = Object.fromEntries(sent.map((s) => [s.endpoint, s.body]));
    expect(byEndpoint['https://relay.test/push/quiet']).toEqual({
      v: 1,
      type: 'new_mail',
      accountId: 'acc',
      folder: 'INBOX',
      count: 1,
      messageId: 'm1',
      unreadCount: 4,
    });
    expect(byEndpoint['https://relay.test/push/chatty']).toMatchObject({
      from: 'Ann',
      subject: 'Quarterly numbers',
    });
  });

  it('adds the start of the text where previews are asked, and sends without it when it cannot be read', async () => {
    const { notifier, sent } = setup({ snippet: 'Hello Ann,\nthe numbers are in.' });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    const byEndpoint = Object.fromEntries(sent.map((s) => [s.endpoint, s.body]));
    expect(byEndpoint['https://relay.test/push/chatty']).toMatchObject({
      preview: 'Hello Ann, the numbers are in.',
    });
    expect(byEndpoint['https://relay.test/push/quiet']).not.toHaveProperty('preview');
    const failing = setup({ snippet: new Error('db down') });
    await failing.notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    expect(failing.sent).toHaveLength(2);
    expect(failing.sent.find((s) => s.endpoint.endsWith('chatty'))?.body).toMatchObject({ from: 'Ann' });
  });

  it('keeps the browser payload for browsers', async () => {
    const { notifier, sent } = setup({ webSubs: 1 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    expect(sent.find((s) => s.endpoint.startsWith('https://browser.test'))?.body).toMatchObject({
      title: 'Ann',
      body: 'Quarterly numbers',
    });
  });

  it('respects the mute and the notified folders', async () => {
    const muted = setup({ muted: true });
    await muted.notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    expect(muted.sent).toEqual([]);
    const folders = setup({ folders: ['INBOX'] });
    await folders.notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1, 'Spam');
    expect(folders.sent).toEqual([]);
    const work = setup({ folders: ['Work'] });
    await work.notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1, 'Work');
    expect(work.sent[0]?.body).toMatchObject({ folder: 'Work' });
  });
});

describe('notifyNewMail for a user with no browser and no app', () => {
  it('reads no unread count and lists no install', async () => {
    let unreadReads = 0;
    let targetReads = 0;
    const notifier = createNewMailNotifier({
      store: {
        list: async () => [],
        removeIds: async () => {},
        accountState: async () => ({ userId: 'u1', muted: false, enabled: true, folders: ['INBOX'] }),
        unreadCount: async () => {
          unreadReads++;
          return 1;
        },
      },
      devices: {
        any: async () => false,
        targets: async () => {
          targetReads++;
          return [];
        },
        removeIds: async () => {},
        touch: async () => {},
      },
      send: async () => {},
      log: { warn: () => {}, error: () => {} },
    });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    expect([unreadReads, targetReads]).toEqual([0, 0]);
  });
});
