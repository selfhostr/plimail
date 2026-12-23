// The notifications of a browser without a working Web Push: once per push whatever the number of tabs, through the
// service worker when it can, never while the user looks at Plimail.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPushChoice } from '../settings/notifications/pushChoice.ts';
import { type DesktopEnv, pageCard, showPush, type WsPush, watchPush } from './desktopPush.ts';

const chat: WsPush = {
  type: 'push',
  id: 'p1',
  payload: {
    kind: 'chat_message',
    title: 'support',
    body: 'Ann: hello',
    url: '/chat?c=c1',
    key: 'chat:c1',
    mention: true,
  },
};
const mail = { title: 'Ann', body: 'Lunch?', url: '/?m=m1', messageId: 'm1', count: 1 };

function tab(over: Partial<DesktopEnv> = {}) {
  const shown: { title: string; options: NotificationOptions; click(): void }[] = [];
  const env: DesktopEnv = {
    allowed: () => true,
    registration: async () => undefined,
    watching: () => false,
    show: (title, options, click) => void shown.push({ title, options, click }),
    answerMs: 30,
    ...over,
  };
  return { env, shown };
}

beforeEach(() => localStorage.clear());

describe('a push shown by the page', () => {
  it('is shown once by several tabs, and its click opens it', async () => {
    const a = tab();
    const b = tab();
    const open = vi.fn();
    await Promise.all([showPush(chat, open, a.env), showPush(chat, open, b.env)]);
    const all = [...a.shown, ...b.shown];
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ title: 'support', options: { body: 'Ann: hello', tag: 'chat:c1' } });
    all[0]?.click();
    expect(open).toHaveBeenCalledWith('/chat?c=c1');
  });

  it('is not shown at all while one of the tabs is being looked at', async () => {
    const hidden = tab();
    const looked = tab({ watching: () => true });
    await Promise.all([showPush(chat, vi.fn(), hidden.env), showPush(chat, vi.fn(), looked.env)]);
    expect([...hidden.shown, ...looked.shown]).toEqual([]);
  });

  it('is not shown without the permission', async () => {
    const t = tab({ allowed: () => false });
    await showPush(chat, vi.fn(), t.env);
    expect(t.shown).toEqual([]);
  });

  it('goes to the service worker, which answers for all; an older worker that says nothing leaves it to the page', async () => {
    const posted: unknown[] = [];
    const showNotification = vi.fn(async () => {});
    const worker = (answers: boolean) => ({
      postMessage: (m: unknown, ports: readonly MessagePort[]) => {
        posted.push(m);
        if (answers) ports[0]?.postMessage(true);
      },
    });
    const now = tab({ registration: async () => ({ active: worker(true) as never, showNotification }) });
    await showPush(chat, vi.fn(), now.env);
    expect(posted).toEqual([{ type: 'PUSH', id: 'p1', payload: chat.payload }]);
    expect(showNotification).not.toHaveBeenCalled();
    const old = tab({ registration: async () => ({ active: worker(false) as never, showNotification }) });
    await showPush({ ...chat, id: 'p2' }, vi.fn(), old.env);
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(old.shown).toEqual([]);
  });
});

describe('the card of the page', () => {
  it('carries the tag of the worker, so a browser that gets both shows one', () => {
    expect(pageCard(mail, false)).toMatchObject({
      title: 'Ann',
      path: '/mail?m=m1',
      options: { body: 'Lunch?', tag: 'msg:m1' },
    });
    expect(pageCard({ ...mail, count: 3 }, false).options).toMatchObject({
      body: '3 nouveaux messages',
      tag: 'new-mail',
    });
  });

  it('shows neither names nor text when the content is hidden', () => {
    for (const payload of [mail, chat.payload]) {
      const card = pageCard(payload, true);
      expect(card.title).toBe('Plimail');
      expect(JSON.stringify(card)).not.toMatch(/Ann|Lunch|support|hello/);
    }
    expect(pageCard(chat.payload, true).options.body).toBe('Vous êtes mentionné');
  });

  it('never follows an address outside the app', () => {
    expect(pageCard({ ...mail, url: '//evil.example' }, false).path).toBe('/mail');
    expect(pageCard({ ...chat.payload, url: 'https://evil.example' }, false).path).toBe('/chat');
  });
});

describe('what the page tells the server', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is that it notifies by itself, only while the push does not work here and the browser allows it', () => {
    vi.stubGlobal('Notification', { permission: 'granted' });
    const told: boolean[] = [];
    const stop = watchPush('u1', (own) => told.push(own));
    setPushChoice('u1', 'open');
    setPushChoice('u1', 'on');
    // Someone else's choice in this browser is theirs.
    setPushChoice('u2', 'open');
    expect(told).toEqual([false, true, false, false]);
    vi.stubGlobal('Notification', { permission: 'denied' });
    setPushChoice('u1', 'open');
    expect(told.at(-1)).toBe(false);
    stop();
    setPushChoice('u1', 'off');
    expect(told).toHaveLength(5);
  });
});
