// The decorations' mock server (specs/api/chat-decorations.md), in memory: what the members wear, the free choice of
// the caller, and the directory with the addresses an admin gave (made-up ones, of the mock's mails). `window.__mockDeco`
// drives it from a scenario: someone else wears another one (a `profile` event).
import { route } from '@plimail/client';
import { CHAT_DECORATIONS, type ChatDecorationId } from '@plimail/contract';
import { bypass, HttpResponse } from 'msw';
import { chatState } from './chat.ts';
import { MOVING_STILL, movingPicture } from './decorationMoving.ts';
import * as fx from './fixtures.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const uid = (n: number) => fx.id(900 + n);
const tellProfile = (userId: string) =>
  chatState.send(JSON.stringify({ type: 'chat', kind: 'profile', userId }));

const SEED = [
  [uid(1), 'inferno'],
  [uid(2), 'diamant'],
  [uid(3), 'mythique'],
] as const;
/** The addresses the admin gave: those of the senders of the mock's mails (made up, none is real). */
export const addresses = new Map<string, string>([
  [uid(1), 'mathieu@selfhostr.test'],
  [uid(2), 'ann@example.org'],
  [uid(3), 'sophie.martin@perso.test'],
]);

/** Decorations worn by people the caller does not know of (an external person's view): `localStorage['plimail.mock.unknownTaken']`, ids split by commas. */
const unknownTaken = (): ChatDecorationId[] =>
  (globalThis.localStorage?.getItem('plimail.mock.unknownTaken') ?? '')
    .split(',')
    .filter((id): id is ChatDecorationId => (CHAT_DECORATIONS as readonly string[]).includes(id));

/** What the members wear (the caller included). */
const worn = new Map<string, ChatDecorationId>(SEED);

/** Tests: start again. `localStorage['plimail.mock.deco']` (an id) is what the caller wears at the start of a page. */
export function resetDecorations() {
  worn.clear();
  for (const [k, v] of SEED) worn.set(k, v);
  const mine = globalThis.localStorage?.getItem('plimail.mock.deco') as ChatDecorationId | null;
  if (mine && CHAT_DECORATIONS.includes(mine)) worn.set(fx.me.id, mine);
}

/** The decoration a member wears, as the member lists say it. */
export const decorationOf = (userId: string): ChatDecorationId | null => worn.get(userId) ?? null;

/** `localStorage['plimail.mock.decoAnim']` is `1`: a server with the animated images of every decoration. */
const moving = () => globalThis.localStorage?.getItem('plimail.mock.decoAnim') === '1';

/** What chat.me says: every decoration, unless `localStorage['plimail.mock.decorationsOff']` is `1` (a server with none). */
export function decorationsFeature() {
  if (globalThis.localStorage?.getItem('plimail.mock.decorationsOff') === '1') return null;
  return {
    version: 'mock',
    available: [...CHAT_DECORATIONS],
    ...(moving() && { animated: [...CHAT_DECORATIONS] }),
  };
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
  mockRoute(route('chat.decorationImage'), async ({ params }) => {
    const file = String(params.file);
    const id = file.replace(/(?:-anim)?(?:-small)?\.webp$/, '') as ChatDecorationId;
    if (chatState.off() || !decorationsFeature() || !CHAT_DECORATIONS.includes(id)) return notFound();
    // The screenshots are taken with the real images, put next to the build by hand (`public/deco-real`, never in git).
    if (globalThis.localStorage?.getItem('plimail.mock.decoReal') === '1') {
      const real = await fetch(bypass(`/deco-real/${file}`));
      if (real.ok && real.headers.get('content-type')?.startsWith('image/'))
        return new HttpResponse(await real.arrayBuffer(), { headers: { 'Content-Type': 'image/webp' } });
    }
    if (file.includes('-anim')) {
      if (!moving()) return notFound();
      return new HttpResponse(movingPicture(), { headers: { 'Content-Type': 'image/webp' } });
    }
    return new HttpResponse(moving() ? MOVING_STILL : picture(id), {
      headers: { 'Content-Type': 'image/svg+xml' },
    });
  }),
  mockRoute(route('chat.decorationDirectory'), () => {
    if (chatState.off() || !decorationsFeature()) return notFound();
    return {
      version: 'mock',
      taken: [...new Set([...worn.values(), ...unknownTaken()])],
      entries: [...worn].map(([userId, decoration]) => ({
        userId,
        address: addresses.get(userId) ?? null,
        decoration,
      })),
    };
  }),
  mockRoute(route('chat.wearDecoration'), async ({ request }) => {
    if (chatState.off() || !decorationsFeature()) return notFound();
    const b = await body<{ decoration: ChatDecorationId | null }>(request);
    if (b.decoration) {
      // Unique in an organisation: the first keeps it.
      const holder = [...worn].find(([who, id]) => id === b.decoration && who !== fx.me.id)?.[0];
      if (holder || unknownTaken().includes(b.decoration))
        return fail(409, 'This decoration is worn by someone else', {
          code: 'decoration_taken',
          takenBy: holder ? { userId: holder } : null,
        });
      worn.set(fx.me.id, b.decoration);
    } else worn.delete(fx.me.id);
    tellProfile(fx.me.id);
    return { decoration: b.decoration };
  }),
];

resetDecorations();

if (typeof window !== 'undefined') {
  (window as unknown as { __mockDeco: unknown }).__mockDeco = {
    /** Someone else takes a decoration without the `profile` event reaching this page yet (a race lost). */
    take(userId: string, id: ChatDecorationId) {
      worn.set(userId, id);
    },
    /** Someone else wears a decoration (or none): the `profile` event. */
    wear(userId: string, id: ChatDecorationId | null) {
      if (id) worn.set(userId, id);
      else worn.delete(userId);
      tellProfile(userId);
    },
  };
}
