// The Promotions folder of the demo (specs/api/promotions.md). Off for every account until `filePromotions` (the demo
// turns it on for two accounts; the tests call it when they need it).
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { accounts, folders, id } from './fixtures.ts';
import * as mail from './mailFixtures.ts';

type Mode = 'off' | 'trial' | 'on';

const path = (name: RouteId) => `*${contractRoute(name).path}`;

const FOLDER = 'Promotions';

const SHOPS = [
  ['Lumen Déco', 'offres@lumen-deco.example', '−30 % sur toutes les lampes'],
  ['Cabane & Cie', 'promo@cabane-cie.example', 'Nos chalets à moitié prix en janvier'],
  ['Runa Sport', 'hello@runa-sport.example', 'Soldes d’hiver : c’est parti'],
  ['Vélo Passion', 'news@velo-passion.example', 'Votre code de 20 francs vous attend'],
  ['Thé des Cimes', 'news@the-cimes.example', 'Livraison offerte tout le week-end'],
  ['Optique Belvoir', 'info@belvoir.example', 'Deux paires pour le prix d’une'],
] as const;

let modes = new Map<string, Mode>();
let senders: { address: string; place: 'inbox' | 'promotions'; updatedAt: string }[] = [];
const filedMails = new Set<string>();
/** What the recent question still has to file, per account. */
const waiting = new Map<string, number>();

export function resetPromotionsMock() {
  modes = new Map();
  senders = [];
  filedMails.clear();
  waiting.clear();
  for (const list of Object.values(folders)) {
    const at = list.findIndex((f) => f.path === FOLDER);
    if (at >= 0) list.splice(at, 1);
  }
}

function addFolder(accountIndex: number) {
  const account = accounts[accountIndex];
  if (!account) return;
  const list = folders[account.id];
  const inbox = list?.find((f) => f.path === 'INBOX');
  if (!list || !inbox || list.some((f) => f.path === FOLDER)) return;
  list.push({ ...inbox, id: id(1090 + accountIndex), path: FOLDER, name: FOLDER, special_use: null });
}

const reasonOf = (accountId: string) =>
  accounts.find((a) => a.id === accountId)?.name === 'Gmail' ? ('gmail' as const) : null;

/** The account's mail provider sorts by itself: a Promotions folder with one advert, Plimail's sorting off. */
export function sortByProvider(accountIndex: number) {
  const account = accounts[accountIndex];
  if (!account) return;
  addFolder(accountIndex);
  mail.addMail({
    id: id(9300 + accountIndex),
    rank: 90,
    account,
    folder: FOLDER,
    threadId: `<provider-${accountIndex}@mock.test>`,
    fromName: SHOPS[0][0],
    fromEmail: SHOPS[0][1],
    to: [{ name: '', email: account.email_address }],
    subject: SHOPS[0][2],
    when: [0, 9, 0],
    read: false,
    snippet: SHOPS[0][2],
    paragraphs: [`${SHOPS[0][2]}.`],
  });
  const folder = folders[account.id]?.find((f) => f.path === FOLDER);
  if (folder) Object.assign(folder, { unread_count: 1, total_count: 1 });
}

/** Turns the feature on for the accounts at these places, with the demo's advertising already filed. */
export function filePromotions(indexes: number[] = [0, 1]) {
  for (const i of indexes) {
    const account = accounts[i];
    if (!account) continue;
    modes.set(account.id, 'on');
    addFolder(i);
  }
  for (const a of accounts) if (!modes.has(a.id)) waiting.set(a.id, 4);
  const owners = indexes.flatMap((i) => accounts[i] ?? []);
  if (!owners.length) return;
  for (const [n, [fromName, fromEmail, subject]] of SHOPS.entries()) {
    const account = owners[n % owners.length];
    if (!account) continue;
    const mailId = id(9100 + n);
    filedMails.add(mailId);
    mail.addMail({
      id: mailId,
      rank: 100 + n,
      account,
      folder: FOLDER,
      threadId: `<promo-${n}@mock.test>`,
      fromName,
      fromEmail,
      to: [{ name: '', email: account.email_address }],
      subject,
      when: [n < 3 ? 0 : -1, 10 - n, 15],
      read: n !== 1 && n !== 3,
      snippet: subject,
      paragraphs: [`${subject}.`],
    });
  }
  for (const a of owners) {
    const folder = folders[a.id]?.find((f) => f.path === FOLDER);
    const inside = mail.mailsIn(a.id, FOLDER);
    if (!folder) continue;
    folder.unread_count = inside.filter((x) => !x.read).length;
    folder.cached_unread_count = folder.unread_count;
    folder.total_count = inside.length;
    folder.cached_total_count = inside.length;
  }
  senders = [
    { address: 'bonjour@librairie-du-quai.example', place: 'inbox', updatedAt: '2026-12-20T10:00:00.000Z' },
    { address: 'hello@runa-sport.example', place: 'promotions', updatedAt: '2026-12-19T10:00:00.000Z' },
  ];
}

function stateOf(accountId: string) {
  const mode = modes.get(accountId) ?? 'off';
  const reason = reasonOf(accountId);
  const has = !!folders[accountId]?.some((f) => f.path === FOLDER);
  const inFolder = mail.mailsIn(accountId, FOLDER);
  return {
    accountId,
    mode,
    available: reason === null,
    reason,
    folder: has ? FOLDER : null,
    folderMissing: false,
    unread: inFolder.filter((m) => !m.read).length,
    total: inFolder.length,
    filed: inFolder.filter((m) => filedMails.has(m.id)).length,
    trial: mode === 'trial' ? 2 : 0,
  };
}

function state() {
  const list = accounts.map((a) => stateOf(a.id));
  const on = list.filter((a) => a.mode === 'on');
  return {
    accounts: list,
    unread: on.reduce((n, a) => n + a.unread, 0),
    total: on.reduce((n, a) => n + a.total, 0),
  };
}

const preview = (n: number) => {
  const [fromName, fromEmail, subject] = SHOPS[n % SHOPS.length] ?? SHOPS[0];
  return {
    id: id(9200 + n),
    subject,
    from_name: fromName,
    from_email: fromEmail,
    date: '2026-12-20T09:00:00.000Z',
  };
};

const recentOf = (accountId: string) => (reasonOf(accountId) ? 0 : (waiting.get(accountId) ?? 0));

/** The advertising of the last 30 days the account's inbox still holds: none until said. */
export function recentPromotions(accountId: string, count: number) {
  waiting.set(accountId, count);
}

const messageOf = (messageId: string) => mail.findMail(messageId);

export const promotionsHandlers = [
  http.get(path('promotions.state'), () => HttpResponse.json(state())),
  http.put(path('promotions.setMode'), async ({ params, request }) => {
    const accountId = String(params.accountId);
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) return HttpResponse.json({ error: 'Account not found' }, { status: 404 });
    if (reasonOf(accountId))
      return HttpResponse.json({ error: 'Gmail sorts them', code: 'gmail' }, { status: 409 });
    const { mode } = (await request.json()) as { mode: Mode };
    modes.set(accountId, mode);
    if (mode === 'on') addFolder(index);
    return HttpResponse.json({ account: stateOf(accountId) });
  }),
  http.get(path('promotions.recent'), ({ params }) => {
    const count = recentOf(String(params.accountId));
    return HttpResponse.json({
      days: 30,
      count,
      messages: Array.from({ length: count }, (_, n) => ({ ...preview(n), reason: 'subject' })),
    });
  }),
  http.post(path('promotions.fileRecent'), ({ params }) => {
    const accountId = String(params.accountId);
    const moved = recentOf(accountId);
    waiting.set(accountId, 0);
    return HttpResponse.json({ moved, kept: 0, remaining: 0 });
  }),
  http.get(path('promotions.trial'), () =>
    HttpResponse.json({ since: '2026-12-20T09:00:00.000Z', count: 2, messages: [preview(0), preview(1)] }),
  ),
  http.post(path('promotions.putBack'), ({ params }) => {
    const mine = mail.mailsIn(String(params.accountId), FOLDER).filter((m) => filedMails.has(m.id));
    for (const m of mine) mail.moveMail(m.id, 'INBOX');
    return HttpResponse.json({ moved: mine.length, failed: 0, remaining: 0 });
  }),
  http.post(path('promotions.notPromotion'), ({ params }) => {
    const m = messageOf(String(params.id));
    if (!m) return HttpResponse.json({ error: 'Message not found' }, { status: 404 });
    mail.moveMail(m.id, 'INBOX');
    if (modes.get(m.account.id) !== 'on')
      return HttpResponse.json({ id: m.id, folder: 'INBOX', moved: true, sender: null });
    senders = [
      { address: m.fromEmail, place: 'inbox', updatedAt: new Date().toISOString() },
      ...senders.filter((s) => s.address !== m.fromEmail),
    ];
    return HttpResponse.json({
      id: m.id,
      folder: 'INBOX',
      moved: true,
      sender: { address: m.fromEmail, place: 'inbox' },
    });
  }),
  http.post(path('promotions.undoNotPromotion'), async ({ params, request }) => {
    const m = messageOf(String(params.id));
    if (!m) return HttpResponse.json({ error: 'Message not found' }, { status: 404 });
    const { refile } = (await request.json()) as { refile: boolean };
    if (refile) mail.moveMail(m.id, FOLDER);
    senders = senders.filter((s) => s.address !== m.fromEmail);
    return HttpResponse.json({
      id: m.id,
      folder: refile ? FOLDER : 'INBOX',
      moved: refile,
      sender: { address: m.fromEmail, place: null },
    });
  }),
  http.get(path('promotions.senders'), () => HttpResponse.json({ senders })),
  http.delete(path('promotions.forgetSender'), ({ params }) => {
    const address = decodeURIComponent(String(params.address));
    senders = senders.filter((s) => s.address !== address);
    return HttpResponse.json({ ok: true });
  }),
];
