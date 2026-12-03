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
});

describe('sendWithRetry', () => {
  it('retries network errors and 429/5xx, then gives up with the last error', async () => {
    const slept: number[] = [];
    let calls = 0;
    const send = async () => {
      calls++;
      throw calls === 1 ? new Error('ECONNRESET') : http(503);
    };
    await expect(
      sendWithRetry(send, device('d1'), '{}', { delays: [1, 2], sleep: async (ms) => void slept.push(ms) }),
    ).rejects.toMatchObject({ statusCode: 503 });
    expect(calls).toBe(3);
    expect(slept).toEqual([1, 2]);
  });

  it('does not retry a refusal', async () => {
    let calls = 0;
    const send = async () => {
      calls++;
      throw http(410);
    };
    await expect(
      sendWithRetry(send, device('d1'), '{}', { delays: [1], sleep: async () => {} }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
    expect(isTransient(http(400))).toBe(false);
    expect(isTransient(Object.assign(new Error('x'), { name: 'PushEndpointRefused' }))).toBe(false);
    expect(isTransient(http(429))).toBe(true);
  });

  it('succeeds after a transient failure', async () => {
    let calls = 0;
    const send = async () => {
      if (++calls === 1) throw http(502);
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
  function setup(over: { muted?: boolean; folders?: string[]; webSubs?: number } = {}) {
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
      },
      devices: { targets: async () => devices, removeIds: async () => {}, touch: async () => {} },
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
