// The team chat's mock server (specs/api/chat.md), in memory: one organisation of five people, two teams (one with
// webhook cards of each status), a direct message, unread counters. `localStorage['plimail.mock.chatOff']` = `1`
// (or `__mockNoChat` in tests) signs in as a user in no organisation, who sees nothing of the chat.
// `window.__mockChat.incoming(conversationId, text)` posts a message from someone else and sends the `chat` event,
// as the server would.
import { route } from '@plimail/client';
import type {
  ChatAdminMember,
  ChatAdminOrg,
  ChatCard,
  ChatConversation,
  ChatMember,
  ChatMessage,
  ChatRole,
  ChatWebhook,
} from '@plimail/contract';
import { HttpResponse } from 'msw';
import * as fx from './fixtures.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const ORG = { id: fx.id(7000), name: 'Atelier Martin' };
const uid = (n: number) => fx.id(900 + n);

type Person = { id: string; username: string; displayName: string | null; online: boolean };
type Conv = {
  id: string;
  kind: 'team' | 'direct';
  name: string | null;
  members: Set<string>;
  read: Map<string, bigint>;
};
type Hook = ChatWebhook & { conversationId: string };

let seq = 100n;
let state: {
  people: Person[];
  roles: Map<string, ChatRole>;
  convs: Conv[];
  messages: ChatMessage[];
  hooks: Hook[];
  orgs: { id: string; name: string; createdAt: string }[];
} | null = null;

const chatOff = () => {
  const g = globalThis as { __mockNoChat?: boolean };
  if (g.__mockNoChat) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.chatOff') === '1';
  } catch {
    return false;
  }
};

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function seed() {
  seq = 100n;
  const people: Person[] = [
    { id: fx.me.id, username: fx.me.username, displayName: fx.me.displayName, online: true },
    { id: uid(1), username: 'theo', displayName: 'Théo Rossier', online: true },
    { id: uid(2), username: 'claire', displayName: 'Claire Dubois', online: false },
    { id: uid(3), username: 'julien', displayName: 'Julien Favre', online: true },
    { id: uid(5), username: 'lea', displayName: 'Léa Monnet', online: false },
  ];
  const support: Conv = {
    id: fx.id(7101),
    kind: 'team',
    name: 'support',
    members: new Set(people.map((p) => p.id)),
    read: new Map(),
  };
  const general: Conv = {
    id: fx.id(7102),
    kind: 'team',
    name: 'général',
    members: new Set([fx.me.id, uid(1), uid(2), uid(3)]),
    read: new Map(),
  };
  const dm: Conv = {
    id: fx.id(7201),
    kind: 'direct',
    name: null,
    members: new Set([fx.me.id, uid(2)]),
    read: new Map(),
  };
  const hooks: Hook[] = [
    {
      id: fx.id(7301),
      conversationId: support.id,
      name: 'Monitoring',
      createdAt: ago(60 * 24 * 3),
      lastUsedAt: ago(4),
      createdBy: 'Théo Rossier',
    },
  ];
  const messages: ChatMessage[] = [];
  const add = (
    c: Conv,
    minutes: number,
    who: Person | 'hook',
    text: string,
    extra: { card?: ChatCard; mentions?: string[] } = {},
  ) => {
    seq += 1n;
    const hook = who === 'hook' ? hooks[0] : null;
    messages.push({
      id: fx.id(8000 + Number(seq)),
      seq: String(seq),
      conversationId: c.id,
      authorId: hook ? null : (who as Person).id,
      authorName: hook ? hook.name : ((who as Person).displayName ?? (who as Person).username),
      webhookId: hook ? hook.id : null,
      webhook: !!hook,
      text,
      card: extra.card ?? null,
      mentions: extra.mentions ?? [],
      createdAt: ago(minutes),
    });
  };
  const [me, theo, claire, julien] = people as [Person, Person, Person, Person];
  add(support, 60 * 26, theo, 'Bonjour à tous, le nouveau serveur de mail est en place.');
  add(support, 60 * 26 - 1, theo, 'Dites-moi si quelque chose ne va pas.');
  add(support, 60 * 25, me, 'Merci Théo, tout fonctionne de mon côté.');
  add(support, 60 * 2, julien, 'Un client signale des mails en retard ce matin.');
  add(support, 60 * 2 - 2, claire, 'Je regarde les journaux et je vous dis.');
  for (const c of [support, general, dm]) for (const p of c.members) c.read.set(p, seq);
  add(support, 30, 'hook', 'Sauvegarde nocturne terminée.', {
    card: {
      title: 'Sauvegarde mail-01',
      status: 'ok',
      fields: [
        { label: 'Durée', value: '12 min' },
        { label: 'Taille', value: '41,2 Go' },
      ],
    },
  });
  add(support, 12, 'hook', 'Le disque se remplit.', {
    card: {
      title: 'dev VM',
      status: 'warn',
      fields: [
        { label: 'Hôte', value: 'dev (192.168.0.15)' },
        { label: 'Disque', value: '91 %' },
      ],
    },
  });
  add(support, 4, 'hook', 'Le service IMAP ne répond plus.', {
    card: { title: 'mail-02', status: 'bad', fields: [{ label: 'Vérification', value: 'imap:993' }] },
  });
  add(general, 60 * 3, theo, 'Pause café à 15 h ?');
  add(general, 50, julien, '@noe tu peux valider le planning de la semaine ?', { mentions: [me.id] });
  add(dm, 20, claire, 'Tu as un moment pour regarder le devis Favre ?');
  state = {
    people,
    roles: new Map(people.map((p) => [p.id, p.id === fx.me.id ? 'admin' : 'member'])),
    convs: [support, general, dm],
    messages,
    hooks,
    orgs: [{ id: ORG.id, name: ORG.name, createdAt: ago(60 * 24 * 30) }],
  };
}

function db() {
  if (!state) seed();
  return state as NonNullable<typeof state>;
}

/** Tests: start again from the fixture. */
export function resetChat() {
  state = null;
}

let broadcast: ((message: string) => void) | null = null;
export function setChatBroadcaster(fn: (message: string) => void) {
  broadcast = fn;
}

const member = (p: Person): ChatMember => ({
  id: p.id,
  username: p.username,
  displayName: p.displayName,
  role: db().roles.get(p.id) ?? 'member',
  online: p.online,
});

function summary(c: Conv): ChatConversation {
  const s = db();
  const last = s.messages.filter((m) => m.conversationId === c.id);
  const read = c.read.get(fx.me.id) ?? 0n;
  const unread = last.filter((m) => BigInt(m.seq) > read && m.authorId !== fx.me.id);
  const peer =
    c.kind === 'direct' ? s.people.find((p) => p.id !== fx.me.id && c.members.has(p.id)) : undefined;
  return {
    id: c.id,
    kind: c.kind,
    name: c.kind === 'team' ? (c.name ?? '') : (peer?.displayName ?? peer?.username ?? ''),
    peer: peer ? member(peer) : null,
    unread: unread.length,
    mentioned: unread.some((m) => m.mentions.includes(fx.me.id)),
    lastMessageAt: last.at(-1)?.createdAt ?? null,
    lastReadSeq: String(read),
  };
}

const notFound = () => fail(404, 'Not found', { code: 'chat_not_found' });
const mine = (id: string | readonly string[] | undefined) =>
  db().convs.find((c) => c.id === id && c.members.has(fx.me.id));

function post(c: Conv, author: Person | null, text: string): ChatMessage {
  const s = db();
  seq += 1n;
  const mentions = s.people
    .filter(
      (p) =>
        c.members.has(p.id) && new RegExp(`(^|\\s)@${p.username}(?![\\p{L}\\p{N}._@+-])`, 'iu').test(text),
    )
    .map((p) => p.id);
  const message: ChatMessage = {
    id: fx.id(9000 + Number(seq)),
    seq: String(seq),
    conversationId: c.id,
    authorId: author?.id ?? null,
    authorName: author ? (author.displayName ?? author.username) : 'Monitoring',
    webhookId: null,
    webhook: false,
    text,
    card: null,
    mentions,
    createdAt: new Date().toISOString(),
  };
  s.messages.push(message);
  return message;
}

if (typeof window !== 'undefined') {
  (window as unknown as { __mockChat: unknown }).__mockChat = {
    incoming(conversationId: string, text: string, username = 'theo') {
      const c = db().convs.find((x) => x.id === conversationId);
      const author = db().people.find((p) => p.username === username) ?? null;
      if (!c) return;
      const message = post(c, author, text);
      broadcast?.(JSON.stringify({ type: 'chat', kind: 'message', conversationId, message }));
    },
  };
}

const teamOf = (c: Conv) => ({ id: c.id, name: c.name ?? '', memberIds: [...c.members] });

export const chatHandlers = [
  mockRoute(route('chat.me'), () =>
    chatOff()
      ? { org: null, role: null, userId: fx.me.id }
      : { org: ORG, role: db().roles.get(fx.me.id) ?? 'member', userId: fx.me.id },
  ),
  mockRoute(route('chat.members'), () => (chatOff() ? notFound() : { members: db().people.map(member) })),
  mockRoute(route('chat.conversations'), () => {
    if (chatOff()) return notFound();
    const all = db()
      .convs.filter((c) => c.members.has(fx.me.id))
      .map(summary);
    const teams = all.filter((c) => c.kind === 'team').sort((a, b) => a.name.localeCompare(b.name));
    const directs = all
      .filter((c) => c.kind === 'direct')
      .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
    return { conversations: [...teams, ...directs] };
  }),
  mockRoute(route('chat.teams'), () => ({
    teams: db()
      .convs.filter((c) => c.kind === 'team')
      .map(teamOf),
  })),
  mockRoute(route('chat.createTeam'), async ({ request }) => {
    const b = await body<{ name: string; memberIds: string[] }>(request);
    const name = b.name.trim().replace(/^#+/, '').trim();
    if (db().convs.some((c) => c.kind === 'team' && c.name?.toLowerCase() === name.toLowerCase()))
      return fail(409, 'A team with this name already exists', { code: 'chat_team_exists' });
    seq += 1n;
    const c: Conv = {
      id: fx.id(7500 + Number(seq)),
      kind: 'team',
      name,
      members: new Set(b.memberIds),
      read: new Map(),
    };
    db().convs.push(c);
    return HttpResponse.json({ team: teamOf(c) }, { status: 201 });
  }),
  mockRoute(route('chat.updateTeam'), async ({ request, params }) => {
    const c = db().convs.find((x) => x.id === params.id && x.kind === 'team');
    if (!c) return notFound();
    const b = await body<{ name?: string; memberIds?: string[] }>(request);
    if (b.name) c.name = b.name.trim().replace(/^#+/, '').trim();
    if (b.memberIds) c.members = new Set(b.memberIds);
    return { team: teamOf(c) };
  }),
  mockRoute(route('chat.deleteTeam'), ({ params }) => {
    const s = db();
    s.convs = s.convs.filter((c) => c.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('chat.openDirect'), async ({ request }) => {
    const { userId } = await body<{ userId: string }>(request);
    const s = db();
    let c = s.convs.find((x) => x.kind === 'direct' && x.members.has(userId) && x.members.has(fx.me.id));
    if (!c) {
      seq += 1n;
      c = {
        id: fx.id(7600 + Number(seq)),
        kind: 'direct',
        name: null,
        members: new Set([fx.me.id, userId]),
        read: new Map(),
      };
      s.convs.push(c);
    }
    return { conversation: summary(c) };
  }),
  mockRoute(route('chat.conversationMembers'), ({ params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    return {
      members: db()
        .people.filter((p) => c.members.has(p.id))
        .map(member),
    };
  }),
  mockRoute(route('chat.messages'), ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const q = new URL(request.url).searchParams;
    const limit = Number(q.get('limit') ?? 50);
    const before = q.get('before');
    const all = db().messages.filter(
      (m) => m.conversationId === c.id && (!before || BigInt(m.seq) < BigInt(before)),
    );
    return { messages: all.slice(-limit), hasMore: all.length > limit };
  }),
  mockRoute(route('chat.send'), async ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const { text } = await body<{ text: string }>(request);
    const message = post(
      c,
      db().people.find((p) => p.id === fx.me.id) ?? null,
      text.replace(/^\s*\n/, '').trimEnd(),
    );
    c.read.set(fx.me.id, BigInt(message.seq));
    return HttpResponse.json({ message }, { status: 201 });
  }),
  mockRoute(route('chat.markRead'), async ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const { seq: at } = await body<{ seq: string }>(request);
    if (BigInt(at) > (c.read.get(fx.me.id) ?? 0n)) c.read.set(fx.me.id, BigInt(at));
    return { ok: true };
  }),
  mockRoute(route('chat.webhooks'), ({ params }) => {
    const c = mine(params.id);
    if (c?.kind !== 'team') return notFound();
    return {
      webhooks: db()
        .hooks.filter((h) => h.conversationId === c.id)
        .map(({ conversationId: _c, ...h }) => h),
    };
  }),
  mockRoute(route('chat.createWebhook'), async ({ request, params }) => {
    const c = mine(params.id);
    if (c?.kind !== 'team') return notFound();
    const { name } = await body<{ name: string }>(request);
    seq += 1n;
    const hook: Hook = {
      id: fx.id(7400 + Number(seq)),
      conversationId: c.id,
      name: name.trim(),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      createdBy: fx.me.displayName,
    };
    db().hooks.unshift(hook);
    const { conversationId: _c, ...webhook } = hook;
    return HttpResponse.json(
      { webhook, url: `${window.location.origin}/api/chat/hooks/plch_${'Q7x'.repeat(14)}A` },
      { status: 201 },
    );
  }),
  mockRoute(route('chat.revokeWebhook'), ({ params }) => {
    const s = db();
    s.hooks = s.hooks.filter((h) => !(h.id === params.webhookId && h.conversationId === params.id));
    return { ok: true };
  }),

  // The instance admin's organisations: the one above, its people as members.
  mockRoute(route('chatAdmin.listOrgs'), () => ({
    orgs: db().orgs.map(
      (o): ChatAdminOrg => ({
        ...o,
        memberCount: o.id === ORG.id ? db().roles.size : 0,
      }),
    ),
  })),
  mockRoute(route('chatAdmin.createOrg'), async ({ request }) => {
    const { name } = await body<{ name: string }>(request);
    seq += 1n;
    const org = { id: fx.id(7700 + Number(seq)), name: name.trim(), createdAt: new Date().toISOString() };
    db().orgs.push(org);
    return HttpResponse.json({ org: { id: org.id, name: org.name } }, { status: 201 });
  }),
  mockRoute(route('chatAdmin.updateOrg'), async ({ request, params }) => {
    const org = db().orgs.find((o) => o.id === params.id);
    if (!org) return fail(404, 'Not found');
    org.name = (await body<{ name: string }>(request)).name.trim();
    return { org: { id: org.id, name: org.name } };
  }),
  mockRoute(route('chatAdmin.deleteOrg'), ({ params }) => {
    const s = db();
    s.orgs = s.orgs.filter((o) => o.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('chatAdmin.listMembers'), ({ params }) => {
    const s = db();
    if (params.id !== ORG.id) return { members: [] };
    return {
      members: s.people
        .filter((p) => s.roles.has(p.id))
        .map(
          (p): ChatAdminMember => ({
            userId: p.id,
            username: p.username,
            displayName: p.displayName,
            role: s.roles.get(p.id) ?? 'member',
          }),
        ),
    };
  }),
  mockRoute(route('chatAdmin.setMember'), async ({ request, params }) => {
    const s = db();
    const { role } = await body<{ role: ChatRole }>(request);
    const userId = String(params.userId);
    if (params.id !== ORG.id && s.roles.has(userId))
      return fail(409, 'This user is already in another organisation', { code: 'chat_other_org' });
    if (params.id === ORG.id) {
      s.roles.set(userId, role);
      if (!s.people.some((p) => p.id === userId))
        s.people.push({ id: userId, username: `user-${userId.slice(-3)}`, displayName: null, online: false });
    }
    return { ok: true };
  }),
  mockRoute(route('chatAdmin.removeMember'), ({ params }) => {
    db().roles.delete(String(params.userId));
    return { ok: true };
  }),
];
