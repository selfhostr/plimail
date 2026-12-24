import { existsSync } from 'node:fs';
import * as contract from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import {
  appIsInForeground,
  badgeFor,
  type Card,
  cardFor,
  defaultPrefs,
  firstTime,
  INLINE_CACHE,
  inlineImageKey,
  parsePrefs,
  parsePush,
  shellPage,
  strategyFor,
  targetPath,
  unreadCountOf,
} from './swCore.ts';

const origin = 'https://mail.example.test';
const get = (path: string, mode = 'cors') =>
  strategyFor({ method: 'GET', mode }, new URL(path, origin), origin);

describe('what the worker caches', () => {
  it('never touches the API, the socket or other backend paths, even for a navigation', () => {
    for (const path of [
      '/api/mail/messages',
      '/api/mail/messages/1/body',
      '/ws',
      '/oauth/callback',
      '/carddav/x',
    ])
      expect(get(path)).toBe('network');
    expect(get('/api/mail/messages/1/render', 'navigate')).toBe('network');
  });

  it('never caches a write or another origin', () => {
    expect(
      strategyFor({ method: 'POST', mode: 'cors' }, new URL('/assets/index-abc123.js', origin), origin),
    ).toBe('network');
    expect(
      strategyFor(
        { method: 'GET', mode: 'cors' },
        new URL('https://cdn.test/assets/index-abc123.js'),
        origin,
      ),
    ).toBe('network');
  });

  it('leaves to the server every page of its own, as the contract lists them', () => {
    const lists = Object.entries(contract).flatMap(([name, value]) =>
      name.endsWith('Routes') && Array.isArray(value) ? (value as { path: string }[]) : [],
    );
    const own = lists.map((r) => r.path).filter((p) => !p.startsWith('/api/'));
    expect(own).toContain('/recovery-email/confirm');
    for (const path of own) expect([path, get(path, 'navigate')]).toEqual([path, 'network']);
  });

  it('caches the hashed build files, the page and the icons', () => {
    expect(get('/assets/index-D3adB33f.js')).toBe('immutable');
    expect(get('/assets/Inter-wght-latin-Ab12Cd34.woff2')).toBe('immutable');
    expect(get('/mail/abc/INBOX', 'navigate')).toBe('shell-page');
    expect(get('/manifest.webmanifest')).toBe('shell-file');
    expect(get('/icon-512.png')).toBe('shell-file');
  });

  it('leaves everything else to the network', () => {
    expect(get('/something-else.json')).toBe('network');
    expect(get('/assets/readme.txt')).toBe('network');
  });
});

describe('the notification', () => {
  const one = {
    title: 'Alice <alice@x.test>',
    body: 'Facture de mars',
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: '/?m=m-1',
    messageId: 'm-1',
  };

  it('shows the sender and the subject, one tag per message, and opens that message', () => {
    const card = cardFor(one, { hideContent: false });
    expect(card.title).toBe('Mail · Alice <alice@x.test>');
    expect(card.options.body).toBe('Facture de mars');
    expect(card.options.tag).toBe('msg:m-1');
    expect(card.options.data).toEqual({ path: '/mail?m=m-1', messageId: 'm-1' });
  });

  it('with the content hidden, shows neither the sender nor the subject', () => {
    const card = cardFor(one, { hideContent: true });
    expect(card.title).toBe('Mail');
    expect(card.options.body).toBe('Nouveau message');
    expect(JSON.stringify(card)).not.toMatch(/Alice|Facture/);
  });

  it('turns the server count text into French, hidden or not', () => {
    const many = { title: 'Bob', body: '3 new messages', url: '/' };
    expect(cardFor(many, { hideContent: false }).options.body).toBe('3 nouveaux messages');
    expect(cardFor(many, { hideContent: true }).title).toBe('Mail');
    expect(cardFor(many, { hideContent: false }).options.tag).toBe('new-mail');
  });

  it('reads the count the server sends, and keeps one card for a batch', () => {
    const batch = { title: 'Plimail', body: 'Alice: Facture', url: '/', count: 4, messageId: 'm-9' };
    const card = cardFor(batch, { hideContent: false });
    expect(card.options.body).toBe('4 nouveaux messages');
    expect(card.options.tag).toBe('new-mail');
    expect(cardFor({ ...batch, count: 1 }, { hideContent: false }).options).toMatchObject({
      body: 'Alice: Facture',
      tag: 'msg:m-9',
    });
    // A count that is not a positive integer is not one.
    expect(cardFor({ ...batch, count: '4' }, { hideContent: false }).options.body).toBe('Alice: Facture');
    expect(cardFor({ ...batch, count: 0 }, { hideContent: false }).options.body).toBe('Alice: Facture');
  });

  it('only follows a path on this site', () => {
    expect(targetPath('https://evil.test/')).toBe('/mail');
    expect(targetPath('//evil.test/x')).toBe('/mail');
    expect(targetPath(undefined)).toBe('/mail');
    expect(targetPath('/')).toBe('/mail');
    expect(targetPath('/?m=a%20b')).toBe('/mail?m=a%20b');
    expect(targetPath('/calendar')).toBe('/calendar');
  });

  it('survives a payload that is not JSON', () => {
    expect(parsePush('not json')).toEqual({});
    expect(parsePush(null)).toEqual({});
    expect(cardFor(parsePush('[]'), { hideContent: false }).title).toBe('Mail');
  });
});

describe('when to stay quiet', () => {
  it('a visible window is the app in the foreground', () => {
    expect(appIsInForeground([{ visibilityState: 'visible', focused: true }])).toBe(true);
    expect(appIsInForeground([{ visibilityState: 'hidden', focused: false }])).toBe(false);
    expect(appIsInForeground([])).toBe(false);
  });

  it('reads the unread count only when it is a count', () => {
    expect(unreadCountOf({ unreadCount: 4 })).toBe(4);
    expect(unreadCountOf({ unreadCount: 0 })).toBe(0);
    expect(unreadCountOf({})).toBeNull();
    expect(unreadCountOf({ unreadCount: -1 })).toBeNull();
    expect(unreadCountOf({ unreadCount: '3' })).toBeNull();
  });

  it('prefers the badge count (mail and chat) and falls back to the mail count', () => {
    expect(unreadCountOf({ badgeCount: 9, unreadCount: 4 })).toBe(9);
    expect(unreadCountOf({ badgeCount: 0, unreadCount: 4 })).toBe(0);
    expect(unreadCountOf({ badgeCount: 5 })).toBe(5);
    expect(unreadCountOf({ badgeCount: -1, unreadCount: 4 })).toBe(4);
    expect(unreadCountOf({ badgeCount: '2' })).toBeNull();
    expect(unreadCountOf({ kind: 'chat_message' })).toBeNull();
  });

  it('shows nothing from a push when the badge is off, and an absolute number otherwise', () => {
    expect(badgeFor({ badgeCount: 9, unreadCount: 4 }, { hideContent: false, noBadge: true })).toBe('clear');
    expect(badgeFor({}, { hideContent: false, noBadge: true })).toBe('clear');
    // Absolute: the same number as the open app computes, set again, never added to it.
    expect(badgeFor({ badgeCount: 9, unreadCount: 4 }, { hideContent: false })).toBe(9);
    expect(badgeFor({ badgeCount: 9 }, { hideContent: false })).toBe(
      badgeFor({ badgeCount: 9 }, { hideContent: true }),
    );
    expect(badgeFor({ title: 'x' }, { hideContent: false })).toBeNull();
  });

  it('reads the preferences, with a broken value meaning the default', () => {
    expect(parsePrefs('{"hideContent":true}')).toEqual({ hideContent: true });
    expect(parsePrefs('{')).toEqual({ hideContent: false });
    expect(parsePrefs('{"hideContent":false,"noBadge":true}')).toEqual({ hideContent: false, noBadge: true });
    expect(parsePrefs(null)).toEqual({ hideContent: false });
  });
});

describe('offline body documents', () => {
  const origin = 'https://mail.example';
  const id = '0a1b2c3d-0000-4000-8000-00000000abcd';
  const at = (path: string) => new URL(path, origin);

  it('falls back only for the render route, by message and theme', async () => {
    const { offlineRenderKey } = await import('./swCore.ts');
    expect(
      offlineRenderKey({ method: 'GET' }, at(`/api/mail/messages/${id}/render?theme=light`), origin),
    ).toBe(`${id}:light`);
    expect(
      offlineRenderKey(
        { method: 'GET' },
        at(`/api/mail/messages/${id}/render?theme=dark&remoteImages=1`),
        origin,
      ),
    ).toBe(`${id}:dark`);
    expect(offlineRenderKey({ method: 'GET' }, at(`/api/mail/messages/${id}/body`), origin)).toBeNull();
    expect(offlineRenderKey({ method: 'POST' }, at(`/api/mail/messages/${id}/render`), origin)).toBeNull();
    expect(
      offlineRenderKey(
        { method: 'GET' },
        new URL(`/api/mail/messages/${id}/render`, 'https://evil.example'),
        origin,
      ),
    ).toBeNull();
  });

  it('serves a saved document with the render route’s CSP, never sniffed nor cached', async () => {
    const { offlineRenderHeaders } = await import('./swCore.ts');
    expect(offlineRenderHeaders("sandbox allow-same-origin; script-src 'none'")).toEqual({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "sandbox allow-same-origin; script-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    expect(offlineRenderHeaders(undefined)['Content-Security-Policy']).toBe(
      "sandbox; default-src 'none'; base-uri 'none'",
    );
  });
});

describe('the page of a navigation', () => {
  const page = (body: string, status = 200) => new Response(body, { status });

  it('is the network one when the server answers, not the page of an older build kept in the cache', async () => {
    const res = await shellPage(Promise.resolve(page('new build')), page('old build'));
    expect(await res.text()).toBe('new build');
  });

  it('is the cached one offline, or while the server answers an error', async () => {
    expect(await (await shellPage(Promise.reject(new TypeError('offline')), page('kept'))).text()).toBe(
      'kept',
    );
    expect(await (await shellPage(Promise.resolve(page('down', 502)), page('kept'))).text()).toBe('kept');
  });

  it('is the network answer, or its failure, when nothing is cached', async () => {
    expect((await shellPage(Promise.resolve(page('down', 502)), undefined)).status).toBe(502);
    await expect(shellPage(Promise.reject(new TypeError('offline')), undefined)).rejects.toThrow('offline');
  });
});

describe('a calendar reminder', () => {
  const now = new Date(2026, 11, 16, 8, 0, 0);
  const at = (h: number, m = 0, d = 16) => new Date(2026, 11, d, h, m, 0).toISOString();
  const base = {
    kind: 'reminder',
    title: 'Standup',
    body: 'In 15 min',
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: '/calendar?view=day&week=2026-12-16&open=ev1',
    reminderKey: 'ev1||123',
    location: 'Room 4',
  };

  it('shows the title, the time left and the place, and opens the agenda on the event', () => {
    const card = cardFor(
      { ...base, start: at(8, 15), allDay: false },
      { hideContent: false },
      { now, locale: 'en' },
    );
    expect(card.title).toBe('Calendar · Standup');
    expect(card.options.body).toMatch(/^in 15 minutes \(.*\) - Room 4$/);
    expect(card.options.tag).toBe('reminder:ev1||123');
    expect(card.options.data.path).toBe('/calendar?view=day&week=2026-12-16&open=ev1');
  });

  it('says tomorrow with the hour, and now for an event that starts', () => {
    expect(
      cardFor(
        { ...base, location: null, start: at(9, 0, 17), allDay: false },
        { hideContent: false },
        { now, locale: 'en' },
      ).options.body,
    ).toMatch(/^tomorrow, /);
    expect(
      cardFor(
        { ...base, location: null, start: at(8, 0), allDay: false },
        { hideContent: false },
        { now, locale: 'en' },
      ).options.body,
    ).toBe('now');
  });

  it('hides the event with the content preference and is not the new mail card', () => {
    const card = cardFor(
      { ...base, start: at(8, 15), allDay: false },
      { hideContent: true },
      { now, locale: 'en' },
    );
    expect(card.title).toBe('Calendar');
    expect(card.options.body).not.toContain('Room');
  });
});

describe('a team chat message', () => {
  const chat = {
    kind: 'chat_message',
    title: 'support',
    body: 'Ann Example: @bob can you look at the disk alert?',
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: '/chat?c=6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
    key: 'chat:6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
    conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
    chatMessageId: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
    mention: true,
  };

  it('shows the team and the author with the text, tagged by the conversation, and opens it', () => {
    const card = cardFor(chat, { hideContent: false });
    expect(card.title).toBe('Messagerie · support');
    expect(card.options.body).toBe('Ann Example: @bob can you look at the disk alert?');
    expect(card.options.tag).toBe('chat:6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f');
    expect(card.options.data.path).toBe('/chat?c=6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f');
    expect(card.options.data.messageId).toBeUndefined();
  });

  it('hides the names and the text with the content preference, keeping the tag and the target', () => {
    const card = cardFor(chat, { hideContent: true });
    expect(card.title).toBe('Messagerie');
    expect(card.options.body).toBe('Vous êtes mentionné');
    expect(JSON.stringify(card)).not.toContain('Ann');
    expect(JSON.stringify(card)).not.toContain('disk alert');
    expect(card.options.tag).toBe(chat.key);
    expect(cardFor({ ...chat, mention: false }, { hideContent: true }).options.body).toBe('Nouveau message');
  });

  it('is not the new mail card, and falls back on the chat for a url that is not a path of the app', () => {
    expect(cardFor(chat, { hideContent: false }).options.tag).not.toMatch(/^(msg:|new-mail)/);
    expect(cardFor({ ...chat, url: 'https://evil.example/' }, { hideContent: false }).options.data.path).toBe(
      '/chat',
    );
    expect(cardFor({ ...chat, url: '//evil.example' }, { hideContent: false }).options.data.path).toBe(
      '/chat',
    );
    expect(cardFor({ ...chat, key: undefined }, { hideContent: false }).options.tag).toBeUndefined();
  });
});

describe('the three kinds side by side', () => {
  const card = (kind: string | undefined, locale?: string) =>
    cardFor({ kind, title: 'X', icon: '/icon-512.png', badge: '/badge-96.png' }, defaultPrefs, {
      ...(locale && { locale }),
    });

  it('have their own word, icon, badge and vibration, whatever icon the server sends', () => {
    const cards = [card(undefined), card('chat_message'), card('reminder')];
    for (const of of [
      (c: Card) => c.title,
      (c: Card) => c.options.icon,
      (c: Card) => c.options.badge,
      (c: Card) => JSON.stringify(c.options.vibrate),
    ])
      expect(new Set(cards.map(of)).size).toBe(3);
  });

  it('say the word in the language of the browser, in English for one the app does not speak', () => {
    expect(card('reminder', 'de-CH').title).toBe('Kalender · X');
    expect(card('chat_message', 'pt').title).toBe('Chat · X');
  });

  it('use pictures that are in the build', () => {
    for (const c of [card(undefined), card('chat_message'), card('reminder')])
      for (const file of [c.options.icon, c.options.badge])
        expect(existsSync(`pwa-public${file}`), file).toBe(true);
  });
});

describe('the pictures of saved pages', () => {
  const key = (path: string, method = 'GET', from = origin) =>
    inlineImageKey({ method }, new URL(path, from), origin);

  it('are one entry per hash, whatever the signature', () => {
    expect(key('/api/mail/inline/ab12-_Z?s=one')).toBe(`${origin}/api/mail/inline/ab12-_Z`);
    expect(key('/api/mail/inline/ab12-_Z?s=two')).toBe(`${origin}/api/mail/inline/ab12-_Z`);
  });

  it('are the only API path the worker answers itself: nothing else, no other origin, no write', () => {
    expect(key('/api/mail/messages/x/body')).toBeNull();
    expect(key('/api/mail/inline/a/b')).toBeNull();
    expect(key('/api/mail/inline/')).toBeNull();
    expect(key('/api/mail/inline/ab12', 'POST')).toBeNull();
    expect(key('/api/mail/inline/ab12', 'GET', 'https://evil.test')).toBeNull();
    expect(get('/api/mail/inline/ab12')).toBe('network');
  });

  it('live in the cache the page writes (a worker cannot import page modules)', async () => {
    const { INLINE_CACHE: page } = await import('../offline/inlineImages.ts');
    expect(INLINE_CACHE).toBe(page);
  });
});

describe('a push handed over by several tabs', () => {
  it('counts the first time only, and forgets the oldest', () => {
    const seen = new Set<string>();
    expect([firstTime(seen, 'a', 2), firstTime(seen, 'a', 2)]).toEqual([true, false]);
    firstTime(seen, 'b', 2);
    firstTime(seen, 'c', 2);
    expect(firstTime(seen, 'a', 2)).toBe(true);
  });
});
