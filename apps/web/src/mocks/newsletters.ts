// The Newsletters page on invented senders: what was asked of them is kept in memory, as the server keeps it.
import { type RouteId, route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import type { Sender } from '../screens/newsletters/model.ts';
import { accounts, id } from './fixtures.ts';

const path = (routeId: RouteId) => `*${route(routeId).path}`;
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function sender(n: number, name: string, address: string, more: Partial<Sender> = {}): Sender {
  return {
    accountId: accounts[n % accounts.length]?.id as string,
    address,
    name,
    count: 6,
    read: 2,
    lastAt: ago(1),
    lastMessageId: id(8800 + n),
    method: 'one-click',
    site: 'example.org',
    doubtful: false,
    unchecked: false,
    recipients: [accounts[n % accounts.length]?.email_address as string],
    state: null,
    stateAt: null,
    writesAgain: null,
    blocked: false,
    ...more,
  };
}

const initial = (): Sender[] => [
  sender(1, 'Optique Belvoir', 'info@optique-belvoir.example', {
    state: 'done',
    stateAt: ago(13),
    writesAgain: 12,
  }),
  sender(2, 'Jardin Facile', 'jardin@jardin-facile.example', {
    method: 'page',
    state: 'page',
    stateAt: ago(1),
  }),
  sender(3, 'Bonus Royal', 'win@bonus-royal.example', { method: 'none', doubtful: true }),
  sender(4, 'Lumen Déco', 'offres@lumen-deco.example', { count: 52, read: 1 }),
  sender(5, 'Runa Sport', 'hello@runa-sport.example', {
    count: 38,
    read: 0,
    method: 'page',
    site: 'runa-sport.example',
  }),
  sender(6, 'La Gazette du Lac', 'matin@gazette-lac.example', { count: 90, read: 81, method: 'mail' }),
  sender(7, 'Vélo Passion', 'news@velo-passion.example', { unchecked: true }),
  sender(8, 'Librairie du Quai', 'lettre@librairie-quai.example', { count: 3, read: 3 }),
  sender(9, 'Studio Pixel', 'studio@pixel-atelier.example', { count: 3, read: 0 }),
  sender(10, 'Cabane & Cie', 'news@cabane.example', { state: 'done', stateAt: ago(0) }),
];

export let senders = initial();
export function resetNewsletters() {
  senders = initial();
}

/** Ids of each sender's old mails still to move. */
const moved = new Set<string>();

const byMessage = (messageId: unknown) => senders.find((x) => x.lastMessageId === messageId);
const mark = (x: Sender, state: Sender['state']) => {
  Object.assign(x, { state, stateAt: new Date().toISOString(), writesAgain: null });
};

export const newsletterHandlers = [
  http.get(path('mail.newsletters'), () => HttpResponse.json({ senders, truncated: false })),
  http.get(path('mail.newsletterMessages'), ({ request }) => {
    const address = new URL(request.url).searchParams.get('address') as string;
    if (moved.has(address)) return HttpResponse.json({ ids: [] });
    moved.add(address);
    return HttpResponse.json({ ids: [id(8900), id(8901)] });
  }),
  // Only the invented senders: any other mail goes on to the mailbox's own handlers.
  http.post(path('mail.unsubscribe'), ({ params, request }) => {
    const x = byMessage(params.id);
    if (!x) return undefined;
    const manual = new URL(request.url).searchParams.has('manual');
    if (x.method === 'one-click' && !manual) {
      mark(x, 'done');
      return HttpResponse.json({ ok: true, type: 'one-click' });
    }
    if (x.method === 'mail') {
      mark(x, 'mail');
      const mailto = `mailto:leave@${x.address.split('@')[1]}?subject=unsubscribe`;
      return HttpResponse.json({ ok: true, type: 'mailto', url: null, mailto });
    }
    mark(x, 'page');
    return HttpResponse.json({ ok: true, type: 'url', url: `https://${x.site}/leave`, mailto: null });
  }),
  http.post(path('mail.unsubscribeDone'), ({ params }) => {
    const x = byMessage(params.id);
    if (!x) return undefined;
    mark(x, 'done');
    return HttpResponse.json({ ok: true });
  }),
];
