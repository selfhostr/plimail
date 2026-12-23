// The decorations' mock server (specs/api/chat-decorations.md), in memory: what the others wear, the caller's days of
// use and their picks, with the server's rules (five open, one more a day, Mythique for the flag). `window.__mockDeco`
// drives it from a scenario: days of use, the flag, what someone else wears (a `profile` event).
import { route } from '@plimail/client';
import {
  CHAT_DECORATION_RESERVED,
  CHAT_DECORATIONS,
  CHAT_DECORATIONS_DAILY,
  CHAT_DECORATIONS_START,
  type ChatDecorationId,
  type ChatDecorations,
} from '@plimail/contract';
import { HttpResponse } from 'msw';
import { chatState } from './chat.ts';
import * as fx from './fixtures.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const uid = (n: number) => fx.id(900 + n);
const tellProfile = (userId: string) =>
  chatState.send(JSON.stringify({ type: 'chat', kind: 'profile', userId }));

/** What the other members wear (the caller's own is in `me`). */
const worn = new Map<string, ChatDecorationId>([
  [uid(1), 'foudre'],
  [uid(2), 'samourai'],
  [uid(3), 'ocean'],
]);
// One day of use already counted and told: a page of the mock opens with no notice unless a scenario asks for one.
const me = { worn: null as ChatDecorationId | null, days: 1, seen: 1, mythic: false, counted: true };

/**
 * `localStorage['plimail.mock.deco']`, JSON `{ days, counted, mythic, mine }`, sets the start of a page load (the mock
 * lives in the page: a scenario that needs a state from the first request sets it before the app loads).
 */
function fromStorage() {
  try {
    const raw = globalThis.localStorage?.getItem('plimail.mock.deco');
    if (!raw) return;
    const s = JSON.parse(raw) as {
      days?: number;
      counted?: boolean;
      mythic?: boolean;
      mine?: ChatDecorationId;
    };
    if (typeof s.days === 'number') {
      me.days = s.days;
      me.seen = s.days;
    }
    if (typeof s.counted === 'boolean') me.counted = s.counted;
    if (s.mythic) me.mythic = true;
    if (s.mine) me.worn = s.mine;
  } catch {
    // A malformed value is no scenario.
  }
}

/** Tests: start again. */
export function resetDecorations() {
  worn.clear();
  for (const [k, v] of [
    [uid(1), 'foudre'],
    [uid(2), 'samourai'],
    [uid(3), 'ocean'],
  ] as const)
    worn.set(k, v);
  Object.assign(me, { worn: null, days: 1, seen: 1, mythic: false, counted: true });
  fromStorage();
}

const open = (): ChatDecorationId[] => [
  ...CHAT_DECORATIONS_START,
  ...CHAT_DECORATIONS_DAILY.slice(0, me.days),
  ...(me.mythic ? [CHAT_DECORATION_RESERVED as ChatDecorationId] : []),
];

/** The decoration a member wears, as the member lists say it. */
export const decorationOf = (userId: string): ChatDecorationId | null =>
  userId === fx.me.id ? me.worn : (worn.get(userId) ?? null);

function stateOf(): ChatDecorations {
  const days = Math.min(me.days, CHAT_DECORATIONS_DAILY.length);
  return {
    worn: me.worn,
    items: CHAT_DECORATIONS.map((id) =>
      open().includes(id)
        ? { id, state: 'unlocked' as const, inDays: null }
        : id === CHAT_DECORATION_RESERVED
          ? { id, state: 'reserved' as const, inDays: null }
          : { id, state: 'locked' as const, inDays: CHAT_DECORATIONS_DAILY.indexOf(id) - days + 1 },
    ),
    fresh: days > me.seen ? (CHAT_DECORATIONS_DAILY[days - 1] ?? null) : null,
  };
}

/** What chat.me says: every decoration, unless `localStorage['plimail.mock.decorationsOff']` is `1` (a server with none). */
export function decorationsFeature() {
  if (globalThis.localStorage?.getItem('plimail.mock.decorationsOff') === '1') return null;
  return { version: 'mock', available: [...CHAT_DECORATIONS] };
}

/** A ring in the colour of the decoration, drawn by code: the real images are the server's files, not the repo's. */
function picture(id: ChatDecorationId): string {
  const hue = (CHAT_DECORATIONS.indexOf(id) * 47) % 360;
  const spikes = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    const x = (240 + Math.cos(a) * 214).toFixed(1);
    const y = (240 + Math.sin(a) * 214).toFixed(1);
    return `<circle cx="${x}" cy="${y}" r="16" fill="hsl(${hue} 80% 62%)"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480"><circle cx="240" cy="240" r="148" fill="none" stroke="hsl(${hue} 70% 48%)" stroke-width="40"/><circle cx="240" cy="240" r="172" fill="none" stroke="hsl(${hue} 85% 72%)" stroke-width="6"/>${spikes}</svg>`;
}

const notFound = () => fail(404, 'Not found', { code: 'chat_not_found' });

export const chatDecorationsHandlers = [
  mockRoute(route('chat.decorationImage'), ({ params }) => {
    const id = String(params.file).replace(/(?:-small)?\.webp$/, '') as ChatDecorationId;
    if (chatState.off() || !decorationsFeature() || !CHAT_DECORATIONS.includes(id)) return notFound();
    return new HttpResponse(picture(id), { headers: { 'Content-Type': 'image/svg+xml' } });
  }),
  mockRoute(route('chat.decorations'), () => (chatState.off() ? notFound() : stateOf())),
  mockRoute(route('chat.decorationsVisit'), () => {
    if (chatState.off()) return notFound();
    // One day a visit of this page: the next load counts the next day only when a scenario says so.
    if (!me.counted) {
      me.counted = true;
      me.days += 1;
    }
    return stateOf();
  }),
  mockRoute(route('chat.wearDecoration'), async ({ request }) => {
    if (chatState.off()) return notFound();
    const b = await body<{ decoration: ChatDecorationId | null }>(request);
    if (b.decoration !== null && !open().includes(b.decoration))
      return fail(403, 'This decoration is not unlocked', { code: 'decoration_locked' });
    me.worn = b.decoration;
    tellProfile(fx.me.id);
    return stateOf();
  }),
  mockRoute(route('chat.decorationsSeen'), () => {
    if (chatState.off()) return notFound();
    me.seen = Math.min(me.days, CHAT_DECORATIONS_DAILY.length);
    return { ok: true };
  }),
];

fromStorage();

if (typeof window !== 'undefined') {
  (window as unknown as { __mockDeco: unknown }).__mockDeco = {
    /** The caller's days of use so far, all told; with `counted` false the next visit counts one more (a notice). */
    days(n: number, counted = true) {
      me.days = n;
      me.seen = n;
      me.counted = counted;
    },
    mythic(on: boolean) {
      me.mythic = on;
    },
    /** Someone else wears a decoration (or none): the `profile` event. */
    wear(userId: string, id: ChatDecorationId | null) {
      if (id) worn.set(userId, id);
      else worn.delete(userId);
      tellProfile(userId);
    },
    wearMine(id: ChatDecorationId | null) {
      me.worn = id;
    },
  };
}
