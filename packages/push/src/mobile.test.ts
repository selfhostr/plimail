import { describe, expect, it } from 'vitest';
import { encrypt } from 'web-push';
import type { PushDeviceTarget } from './devices.ts';
import {
  deviceBody,
  fanOutToDevices,
  isTransient,
  MAX_XWING_PAYLOAD_JSON_BYTES,
  mobileNewMailPayload,
  payloadBudget,
  readableSnippet,
  sendWithRetry,
} from './mobile.ts';
import { createNewMailNotifier } from './notify.ts';
import { MAX_CIPHERTEXT_BYTES, MAX_PAYLOAD_JSON_BYTES } from './payload.ts';
import type { PushTarget } from './sender.ts';
import { openXWing, xwingKeyPair } from './xwing.ts';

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

  it('carries the icon count next to the mail count, and leaves it out when unknown', () => {
    const p = mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, false, 9, null, undefined, 12);
    expect(p).toMatchObject({ unreadCount: 9, badgeCount: 12 });
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, false, 9)).not.toHaveProperty('badgeCount');
    expect(mobileNewMailPayload('acc', 'INBOX', [msg('m1')], 1, false, 9, null, undefined, 0)).toHaveProperty(
      'badgeCount',
      0,
    );
  });

  it('keeps room for the icon count in the previews budget', () => {
    const long = 'x'.repeat(5000);
    const big = Number.MAX_SAFE_INTEGER;
    const p = mobileNewMailPayload('acc', 'INBOX', [msg('m1', long, long)], 1, true, big, long, 1760, big);
    expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(1760);
    expect(p.badgeCount).toBe(big);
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

  it('waits for a 429 once, as long as the relay says and 30 s at most, then tries again', async () => {
    const slept: number[] = [];
    let calls = 0;
    const options = { delays: [], sleep: async (ms: number) => void slept.push(ms), random: () => 0 };
    const limited = (after?: string) =>
      Object.assign(http(429), after ? { headers: { 'retry-after': after } } : {});
    const answers = [limited('7'), null, limited('60'), limited('60'), limited()];
    const send = async () => {
      calls++;
      const err = answers.shift();
      if (err) throw err;
    };
    await sendWithRetry(send, device('d1'), '{}', options, { urgency: 'high' });
    await expect(sendWithRetry(send, device('d1'), '{}', options)).rejects.toMatchObject({ statusCode: 429 });
    expect(slept).toEqual([7_000, 30_000]);
    expect(calls).toBe(4);
    // A silent push is not worth the wait.
    await expect(sendWithRetry(send, device('d1'), '{}', options, { urgency: 'low' })).rejects.toMatchObject({
      statusCode: 429,
    });
    expect(slept).toHaveLength(2);
  });

  it('does not try again what was read during the wait', async () => {
    for (const err of [http(429), http(503)]) {
      let calls = 0;
      const send = async () => {
        calls++;
        throw err;
      };
      const options = { sleep: async () => {}, wanted: async () => false };
      expect(await sendWithRetry(send, device('d1'), '{}', options, { urgency: 'high' })).toBe(false);
      expect(calls).toBe(1);
    }
  });

  it('never retries a relay 502, a refusal, or an error that is not a network one', async () => {
    for (const err of [http(502), http(500), http(410), new Error('bad key'), new TypeError('bug')]) {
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
    over: {
      muted?: boolean;
      folders?: string[];
      webSubs?: number;
      snippet?: string | Error;
      chat?: number | Error;
    } = {},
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
      send: async (t, body) => void sent.push({ endpoint: t.endpoint, body: JSON.parse(String(body)) }),
      log: { warn: () => {}, error: () => {} },
      ...(over.chat === undefined
        ? {}
        : {
            chatUnread: async () => {
              if (over.chat instanceof Error) throw over.chat;
              return over.chat as number;
            },
          }),
    });
    return { notifier, sent };
  }

  it('gives apps and browsers the same badgeCount next to the mail-only unreadCount', async () => {
    const { notifier, sent } = setup({ chat: 6, webSubs: 1 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    expect(sent).toHaveLength(3);
    for (const s of sent) expect(s.body).toMatchObject({ unreadCount: 4, badgeCount: 10 });
  });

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

  it('says an encrypted message in words, in the language of the install', async () => {
    const { notifier, sent } = setup({ snippet: '-----BEGIN PGP MESSAGE-----' });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')], 1);
    expect(sent.find((s) => s.endpoint.endsWith('chatty'))?.body).toMatchObject({
      preview: 'Encrypted message',
    });
    expect(readableSnippet('-----BEGIN PGP MESSAGE-----', 'fr-CH')).toBe('Message chiffré');
    expect(readableSnippet('-----BEGIN PGP MESSAGE-----', 'de')).toBe('Verschlüsselte Nachricht');
    expect(readableSnippet('Hello', 'fr')).toBe('Hello');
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

describe('the X-Wing layer of native pushes', () => {
  const pair = xwingKeyPair(Buffer.alloc(32, 5));
  const xwing = Buffer.from(pair.publicKey).toString('base64url');
  const pqDevice = (id: string, previews = false, key = xwing): PushDeviceTarget => ({
    ...device(id, previews),
    xwing: key,
  });
  const open = (body: string | Buffer) => {
    expect(Buffer.isBuffer(body)).toBe(true);
    return JSON.parse(openXWing(pair.seed, body as Buffer).toString('utf8'));
  };
  const quietLog = () => {
    const warns: Array<{ o: Record<string, unknown>; m: string }> = [];
    const warn = (o: unknown, m?: unknown) =>
      void warns.push({ o: o as Record<string, unknown>, m: String(m) });
    return { warns, log: { warn } };
  };

  it('seals the JSON for an install with a key, leaves it as is for one without', () => {
    const { warns, log } = quietLog();
    expect(deviceBody(device('plain'), '{"v":1}', log, 'u1')).toBe('{"v":1}');
    expect(open(deviceBody(pqDevice('pq'), '{"v":1}', log, 'u1'))).toEqual({ v: 1 });
    expect(warns).toEqual([]);
  });

  it('fails closed when the seal fails or the JSON is too long: no previews, one warning per install', () => {
    const { warns, log } = quietLog();
    const broken = Buffer.alloc(1216, 0xff).toString('base64url');
    const withPreviews = JSON.stringify({ v: 1, messageId: 'm', from: 'Ann', subject: 'Pay', preview: 'Hi' });
    expect(deviceBody(pqDevice('fc-bad', true, broken), withPreviews, log, 'u1')).toBe(
      '{"v":1,"messageId":"m"}',
    );
    expect(deviceBody(pqDevice('fc-bad', true, broken), withPreviews, log, 'u1')).toBe(
      '{"v":1,"messageId":"m"}',
    );
    expect(deviceBody(pqDevice('fc-short', false, 'AAAA'), '{"v":1}', log, 'u1')).toBe('{"v":1}');
    // Too long only because of the previews: sealed again without them.
    const long = JSON.stringify({ v: 1, subject: 'x'.repeat(MAX_XWING_PAYLOAD_JSON_BYTES) });
    expect(open(deviceBody(pqDevice('fc-long', true), long, log, 'u1'))).toEqual({ v: 1 });
    // Too long without them (a huge folder path): RFC 8291 only, still without previews.
    const folder = JSON.stringify({ v: 1, folder: 'x'.repeat(MAX_XWING_PAYLOAD_JSON_BYTES), from: 'Ann' });
    const plain = deviceBody(pqDevice('fc-folder', true), folder, log, 'u1');
    expect(typeof plain).toBe('string');
    expect(JSON.parse(plain as string)).not.toHaveProperty('from');
    expect(warns.map((w) => [w.o.device, w.m])).toEqual([
      ['fc-bad', 'push: X-Wing encryption failed, sent with RFC 8291 only and without previews'],
      ['fc-short', 'push: X-Wing encryption failed, sent with RFC 8291 only and without previews'],
      ['fc-long', 'push: X-Wing encryption failed, sent sealed without previews'],
      ['fc-folder', 'push: X-Wing encryption failed, sent with RFC 8291 only and without previews'],
    ]);
    expect(JSON.stringify(warns.map((w) => w.o))).not.toContain(xwing.slice(0, 40));
  });

  it('a payload at the X-Wing budget still fits the relay cap once both layers are on', () => {
    expect(payloadBudget(pqDevice('pq'))).toBe(MAX_XWING_PAYLOAD_JSON_BYTES);
    expect(payloadBudget(device('plain'))).toBe(MAX_PAYLOAD_JSON_BYTES);
    const p = mobileNewMailPayload(
      'acc',
      'INBOX',
      [msg('0190f3c2-9a1b-7c3d-8e4f-5a6b7c8d9e0f', '日'.repeat(3000), 'É'.repeat(3000))],
      Number.MAX_SAFE_INTEGER,
      true,
      Number.MAX_SAFE_INTEGER,
      'Le texte du message '.repeat(100),
      MAX_XWING_PAYLOAD_JSON_BYTES,
    );
    const json = JSON.stringify(p);
    expect(bytes(json)).toBeLessThanOrEqual(MAX_XWING_PAYLOAD_JSON_BYTES);
    expect(bytes(json)).toBeGreaterThan(MAX_XWING_PAYLOAD_JSON_BYTES - 32);
    const { log } = quietLog();
    const frame = deviceBody(pqDevice('pq'), json, log, 'u1') as Buffer;
    // A real RFC 8291 encryption with web-push, the one sendNotification does: what the relay counts.
    const { cipherText } = encrypt(
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      Buffer.alloc(16, 1).toString('base64url'),
      frame,
      'aes128gcm',
    );
    expect(cipherText.length).toBeLessThanOrEqual(MAX_CIPHERTEXT_BYTES);
    expect(open(frame)).toEqual(p);
  });

  it('fanOutToDevices sends each install its own body, and a broken key still delivers', async () => {
    const bodies: Record<string, string | Buffer> = {};
    const { warns, log } = quietLog();
    await fanOutToDevices(
      {
        devices: {
          any: async () => true,
          targets: async () => [device('plain'), pqDevice('pq'), pqDevice('bad', false, 'AAAA')],
          removeIds: async () => {},
          touch: async () => {},
        },
        send: async (t: PushTarget, body) => {
          bodies[t.endpoint.split('/').pop() as string] = body;
        },
        log: { ...log, error: () => {} },
        retry: { delays: [], sleep: async () => {} },
      },
      'u1',
      () => '{"v":1}',
    );
    expect(bodies.plain).toBe('{"v":1}');
    expect(open(bodies.pq as Buffer)).toEqual({ v: 1 });
    expect(bodies.bad).toBe('{"v":1}');
    expect(warns).toHaveLength(1);
  });

  it('the notifier trims previews to the X-Wing budget and seals for those installs', async () => {
    const sent: Record<string, string | Buffer> = {};
    const notifier = createNewMailNotifier({
      store: {
        list: async () => [],
        removeIds: async () => {},
        accountState: async () => ({ userId: 'u1', muted: false, enabled: true, folders: ['INBOX'] }),
        unreadCount: async () => 4,
      },
      devices: {
        any: async () => true,
        targets: async () => [device('plain', true), pqDevice('pq', true)],
        removeIds: async () => {},
        touch: async () => {},
      },
      send: async (t, body) => {
        sent[t.endpoint.split('/').pop() as string] = body;
      },
      log: { warn: () => {}, error: () => {} },
    });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1', 'é'.repeat(4000), 'Ann')], 1);
    const plain = JSON.parse(String(sent.plain));
    const pq = open(sent.pq as Buffer);
    expect(pq).toMatchObject({ v: 1, type: 'new_mail', messageId: 'm1', from: 'Ann', unreadCount: 4 });
    expect(bytes(JSON.stringify(pq))).toBeLessThanOrEqual(MAX_XWING_PAYLOAD_JSON_BYTES);
    expect(plain.subject.length).toBeGreaterThan(pq.subject.length);
  });
});
