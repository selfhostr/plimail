// The mail of apps/web/e2e/mockups/Main.dc.html as API answers, for `vite --mode mock`, the component tests and the
// visual test. A small in-memory mailbox: reads, stars, archives and deletes change it, and the next list,
// thread or message answer shows the change, as the server would. `resetMailMock()` puts it back.
import type {
  AttachmentScan,
  AttachmentScanResponse,
  MailAddress,
  MessageBody,
  MessageDetail,
  MessageListItem,
  ThreadListItem,
  ThreadMessage,
} from '@plimail/contract';
import type { z } from 'zod';
import { clientMails, conversationMails } from './conversationFixtures.ts';
import { accounts, id } from './fixtures.ts';
import { previewMails } from './previewFixtures.ts';
import { safetyMails } from './safetyFixtures.ts';

type In<S extends z.ZodType> = z.input<S>;

type Account = (typeof accounts)[number];

function account(index: number): Account {
  const a = accounts[index];
  if (!a) throw new Error(`no account ${index}`);
  return a;
}

const perso = account(0);
const selfhostr = account(1);
const gmail = account(2);

/** One message of the mailbox. `rank` is the mockup's list order, which the list answers keep. */
export type Mail = {
  id: string;
  /** The server vouches for the sender (`sender_verified`); absent: not said. */
  senderVerified?: boolean;
  rank: number;
  account: Account;
  folder: string;
  threadId: string;
  /** The Message-ID, when the mail shares its thread with others; else the thread id stands for it. */
  messageId?: string;
  fromName: string;
  fromEmail: string;
  to: In<typeof MailAddress>[];
  subject: string;
  /** Days from today, then local hours and minutes. */
  when: [number, number, number];
  read: boolean;
  snippet: string;
  paragraphs: string[];
  attachments?: { part: string; filename: string; type: string; size: number }[];
  /** The body has remote images, blocked until asked for. */
  remoteImages?: boolean;
  /** The open-tracking images and tracking links the server kept from the reader. */
  trackers?: { pixels: number; links: number };
  /** The sender offers a one-click `List-Unsubscribe`. */
  unsubscribe?: boolean;
  /** A body of its own instead of the paragraphs (links, for the safety signs). */
  html?: string;
  /** `risk` of an attachment by part, and the body's safety fields: asked on issue #49 (`safetyFixtures.ts`). */
  risks?: Record<string, 'block' | 'warn'>;
  /** The answer of `mail.getAttachmentScan` by part; a part not listed is `ok`, read. */
  scans?: Record<string, Omit<In<typeof AttachmentScan>, 'part'>>;
  pgp?: 'encrypted' | 'signed';
  safety?: Record<string, unknown>;
};

const G3 = '<g3@selfhostr.test>';

export const mails: Mail[] = [
  {
    id: id(7003),
    rank: 0,
    account: selfhostr,
    folder: 'INBOX',
    threadId: G3,
    fromName: 'Mathieu',
    fromEmail: 'mathieu@selfhostr.test',
    to: [{ name: '', email: 'noe@selfhostr.test' }],
    subject: 'shadow run G3',
    when: [-1, 17, 5],
    read: true,
    snippet: 'Voici la PR du shadow run pour G3.',
    paragraphs: ['Salut,', 'Voici la PR du shadow run pour G3. Tu peux relire ?', 'Mathieu'],
    attachments: [{ part: '2', filename: 'notes-pr.txt', type: 'text/plain', size: 2 * 1024 }],
  },
  {
    id: id(7002),
    rank: 0,
    account: selfhostr,
    folder: 'Sent',
    threadId: G3,
    fromName: 'Noé',
    fromEmail: 'noe@selfhostr.test',
    to: [{ name: 'Mathieu', email: 'mathieu@selfhostr.test' }],
    subject: 'Re: shadow run G3',
    when: [0, 8, 15],
    read: true,
    snippet: 'Je regarde ce matin.',
    paragraphs: ['Je regarde ce matin.', 'Noé'],
  },
  {
    id: id(7001),
    rank: 0,
    account: selfhostr,
    folder: 'INBOX',
    threadId: G3,
    senderVerified: true,
    fromName: 'Mathieu',
    fromEmail: 'mathieu@selfhostr.test',
    to: [{ name: '', email: 'noe@selfhostr.test' }],
    subject: 'Re: shadow run G3',
    when: [0, 9, 52],
    read: false,
    snippet: "J'ai relu la PR du shadow run, deux remarques…",
    paragraphs: [
      'Salut,',
      "J'ai relu la PR du shadow run. Les garde-fous de démarrage sont bons, il me reste deux remarques sur le rôle en lecture seule et sur le désabonnement.",
      'On peut le lancer ce soir si tu valides de ton côté.',
      'Mathieu',
    ],
    attachments: [
      { part: '2', filename: 'rapport-shadow-run.pdf', type: 'application/pdf', size: 240 * 1024 },
      { part: '3', filename: 'compare.log', type: 'text/plain', size: 18 * 1024 },
      { part: '4', filename: 'capture.png', type: 'image/png', size: Math.round(1.2 * 1024 * 1024) },
    ],
  },
  // A draft of the Drafts folder: Écrire reopens it (screens/compose/savedDraft.ts).
  {
    id: id(7801),
    rank: 0,
    account: selfhostr,
    folder: 'Drafts',
    threadId: '<draft-devis@selfhostr.test>',
    fromName: 'Noé',
    fromEmail: 'noe@selfhostr.test',
    to: [{ name: 'Sophie Martin', email: 'sophie.martin@perso.test' }],
    subject: 'Devis atelier',
    when: [0, 7, 40],
    read: true,
    snippet: "Voici le devis de l'atelier.",
    paragraphs: ['Bonjour Sophie,', "Voici le devis de l'atelier."],
    attachments: [{ part: '2', filename: 'devis.pdf', type: 'application/pdf', size: 12 }],
  },
  single(
    7101,
    1,
    perso,
    'Banque Raiffeisen',
    'info@raiffeisen.ch',
    "Calendrier de l'Avent",
    [0, 11, 17],
    false,
    "Des cadeaux à gagner jusqu'à Noël",
  ),
  single(
    7102,
    2,
    gmail,
    'La Poste',
    'noreply@post.ch',
    'Distribution effectuée : colis de Digitec',
    [0, 10, 34],
    false,
    'Votre envoi a été distribué ce matin',
  ),
  {
    ...single(
      7103,
      3,
      gmail,
      'Recraft',
      'hello@recraft.ai',
      'Get to know Recraft Studio',
      [0, 8, 40],
      true,
      'From your first generation to a finished asset',
    ),
    remoteImages: true,
    unsubscribe: true,
    trackers: { pixels: 2, links: 1 },
  },
  single(
    7104,
    4,
    perso,
    'Sophie Martin',
    'sophie.martin@gmail.com',
    'Photos du week-end',
    [-1, 20, 41],
    true,
    'Je t’envoie le lien de l’album',
  ),
  single(
    7105,
    5,
    perso,
    'Board Game Arena',
    'news@boardgamearena.com',
    'Évolution de nos politiques',
    [-1, 18, 2],
    true,
    'Nous mettons à jour notre politique de confidentialité',
  ),
  single(
    7106,
    6,
    selfhostr,
    'Vercel',
    'ship@vercel.com',
    'Domaines .com en promotion',
    [-1, 14, 20],
    true,
    "Jusqu'à 98 % sur 30 extensions",
  ),
  ...safetyMails,
  // Sent to a company: the row's avatar is the recipient's favicon, not the domain of Noé's own mailbox.
  {
    id: id(7802),
    rank: 0,
    account: perso,
    folder: 'Sent',
    threadId: '<sent-raiffeisen@mock.test>',
    fromName: 'Noé',
    fromEmail: 'noe@perso.test',
    to: [{ name: 'Banque Raiffeisen', email: 'info@raiffeisen.ch' }],
    subject: 'Ma demande de carte',
    when: [-2, 9, 30],
    read: true,
    snippet: 'Bonjour, je souhaite une nouvelle carte.',
    paragraphs: ['Bonjour,', 'Je souhaite une nouvelle carte.', 'Noé'],
  },
  ...previewMails,
  ...conversationMails,
  ...clientMails,
];

function single(
  n: number,
  rank: number,
  acc: Account,
  fromName: string,
  fromEmail: string,
  subject: string,
  when: [number, number, number],
  read: boolean,
  snippet: string,
): Mail {
  return {
    id: id(n),
    rank,
    account: acc,
    folder: 'INBOX',
    threadId: `<${n}@mock.test>`,
    fromName,
    fromEmail,
    to: [{ name: '', email: acc.email_address }],
    subject,
    when,
    read,
    snippet,
    paragraphs: [`${snippet}.`],
  };
}

/** What the user changed since the last reset. */
const state = {
  read: new Map<string, boolean>(),
  starred: new Map<string, boolean>(),
  gone: new Set<string>(),
  /** Moved, archived, trashed or snoozed: the folder the message is in now. */
  folder: new Map<string, string>(),
  snoozed: new Map<string, { until: string; from: string }>(),
  unsubscribed: new Map<string, 'done' | 'page' | 'mail' | 'failed' | 'unknown'>(),
  category: new Map<string, string>(),
  pinned: new Set<string>(),
  /** Messages answered, answered to all or forwarded, by id. */
  handled: new Map<string, 'reply' | 'replyAll' | 'forward'>(),
  /** Muted conversations, by thread id. */
  muted: new Set<string>(),
  /** Label ids on a message, in the order they were put on. */
  labels: new Map<string, string[]>(),
  /** The user's labels (`labels.list`), reset to the two the fixtures start with. */
  labelDefs: [] as MockLabel[],
  /** Copies a move to another account made there: a new message with a new id, as the destination's sync files it. */
  copies: [] as Mail[],
};

export type MockLabel = { id: string; name: string; color: string; keyword: string; created_at: string };

const SEED_LABELS: MockLabel[] = [
  {
    id: '7d1a0000-0000-4000-8000-000000000001',
    name: 'Factures',
    color: '#3b82f6',
    keyword: '$plimail_0a0a0a0a0a01',
    created_at: '2026-12-01T09:00:00.000Z',
  },
  {
    id: '7d1a0000-0000-4000-8000-000000000002',
    name: 'Voyage',
    color: '#22c55e',
    keyword: '$plimail_0a0a0a0a0a02',
    created_at: '2026-12-01T09:01:00.000Z',
  },
];
state.labelDefs = SEED_LABELS.map((l) => ({ ...l }));

export function resetMailMock() {
  state.read.clear();
  state.starred.clear();
  state.gone.clear();
  state.folder.clear();
  state.snoozed.clear();
  state.unsubscribed.clear();
  state.category.clear();
  state.pinned.clear();
  state.handled.clear();
  state.muted.clear();
  state.labels.clear();
  state.labelDefs = SEED_LABELS.map((l) => ({ ...l }));
  state.copies = [];
}

/** A mail the demo adds after the start; gone at the next reset. */
export function addMail(m: Mail) {
  state.copies.push(m);
}

/** The live mails of one folder of an account, with what was read since. */
export function mailsIn(accountId: string, folder: string): Mail[] {
  return live()
    .filter((m) => m.account.id === accountId && folderOf(m) === folder)
    .map((m) => ({ ...m, read: isRead(m) }));
}

export function folderOf(m: Mail): string {
  return state.folder.get(m.id) ?? m.folder;
}

function live(): Mail[] {
  return [...mails, ...state.copies].filter((m) => !state.gone.has(m.id));
}

export function findMail(messageId: string): Mail | undefined {
  return live().find((m) => m.id === messageId);
}

/** The first received message whose subject starts with `subject`, as `mail.messageByMessageId` finds it. */
export function findBySubject(
  subject: string,
): { id: string; accountId: string; folder: string } | undefined {
  const m = live()
    .filter((x) => x.subject.startsWith(subject))
    // A task comes from a mail received: the inbox copy first, not the reply in Sent.
    .sort((a, b) => Number(b.folder === 'INBOX') - Number(a.folder === 'INBOX') || a.rank - b.rank)[0];
  return m ? { id: m.id, accountId: m.account.id, folder: m.folder } : undefined;
}

function isRead(m: Mail) {
  return state.read.get(m.id) ?? m.read;
}

function isStarred(m: Mail) {
  return state.starred.get(m.id) ?? false;
}

/** What the second round of actions changes: category, pin, mute. */
export const flagsState = state;

function dateOf(m: Mail, now: Date): string {
  const d = new Date(now);
  d.setDate(d.getDate() + m.when[0]);
  d.setHours(m.when[1], m.when[2], 0, 0);
  return d.toISOString();
}

function base(m: Mail, now: Date) {
  return {
    id: m.id,
    uid: String(1000 + Number(m.id.slice(-4))),
    folder: folderOf(m),
    message_id: m.messageId ?? (m.threadId === G3 ? `<${m.id}@selfhostr.test>` : m.threadId),
    subject: m.subject,
    from_name: m.fromName,
    from_email: m.fromEmail,
    to_addresses: m.to,
    cc_addresses: [],
    reply_to: null,
    in_reply_to: null,
    thread_references: null,
    date: dateOf(m, now),
    snippet: m.snippet,
    is_read: isRead(m),
    is_starred: isStarred(m),
    has_attachments: (m.attachments?.length ?? 0) > 0,
    account_id: m.account.id,
    account_name: m.account.name,
    account_email: m.account.email_address,
    account_color: m.account.color,
    delivery_addresses: null,
    sender_verified: m.senderVerified ?? null,
    is_pinned: state.pinned.has(m.id),
    is_muted: state.muted.has(m.threadId),
    is_answered: state.handled.get(m.id) === 'reply' || state.handled.get(m.id) === 'replyAll',
    is_forwarded: state.handled.get(m.id) === 'forward',
    is_replied_all: state.handled.get(m.id) === 'replyAll',
    labels: [...(state.labels.get(m.id) ?? [])],
  };
}

/** Whether the message carries the label (an id). */
export const hasLabel = (m: Mail, labelId: string) => (state.labels.get(m.id) ?? []).includes(labelId);

/** Without an account: the inboxes, or the Promotions folders. */
const unifiedFolder = (folder: string | null | undefined) => (folder === 'Promotions' ? folder : 'INBOX');

/** A label's list with no folder named spans every folder but Trash and Junk, as the server's does. */
function inScope(m: Mail, folder: string, query: { folder?: string | null; label?: string | null }) {
  if (query.label && !query.folder) return !['Trash', 'Junk'].includes(folderOf(m));
  return folderOf(m) === folder;
}

function unsubscribe(m: Mail) {
  return m.unsubscribe
    ? {
        list_unsubscribe: `<https://${m.fromEmail.split('@')[1]}/unsubscribe>`,
        list_unsubscribe_post: 'List-Unsubscribe=One-Click',
      }
    : { list_unsubscribe: null, list_unsubscribe_post: null };
}

/** `mail.listMessages` with `threaded=true`: one row per thread, the newest message with the opener's subject. */
export function threadedList(
  now: Date,
  query: {
    accountId?: string | null;
    folder?: string | null;
    category?: string | null;
    label?: string | null;
    offset?: number;
    limit?: number;
  },
): { messages: In<typeof ThreadListItem>[]; total: number; threaded: true } {
  const own = accounts.find((a) => a.id === query.accountId);
  const folder = own ? (query.folder ?? 'INBOX') : unifiedFolder(query.folder);
  const listed = live().filter(
    (m) =>
      inScope(m, folder, query) &&
      (!own || m.account.id === own.id) &&
      (!query.label || hasLabel(m, query.label)),
  );
  const groups = new Map<string, Mail[]>();
  for (const m of listed) groups.set(m.threadId, [...(groups.get(m.threadId) ?? []), m]);
  const rows = [...groups.values()].map((group) => {
    const byDate = [...group].sort((a, b) => dateOf(a, now).localeCompare(dateOf(b, now)));
    const opener = byDate[0] as Mail;
    const newest = byDate.at(-1) as Mail;
    const row: In<typeof ThreadListItem> = {
      ...base(newest, now),
      subject: opener.subject,
      from_name: opener.fromName,
      from_email: opener.fromEmail,
      sender_verified: opener.senderVerified ?? null,
      reply_sender_verified: newest.senderVerified ?? null,
      thread_id: newest.threadId,
      reply_from_name: newest.fromName,
      reply_from_email: newest.fromEmail,
      reply_subject: newest.subject,
      category: state.category.get(newest.id) ?? null,
      ...unsubscribe(newest),
      is_bulk: null,
      reaction_emoji: null,
      has_contact_photo: false,
      message_count: live().filter((m) => m.threadId === newest.threadId).length,
      unread_count: group.filter((m) => !isRead(m)).length,
      others_starred: group.some((m) => m !== newest && isStarred(m)),
      has_attachments: group.some((m) => (m.attachments?.length ?? 0) > 0),
    };
    return { row, rank: Math.min(...group.map((m) => m.rank)) };
  });
  // Pinned mail first, as the server orders it.
  if (query.category) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if ((rows[i]?.row.category ?? 'primary') !== query.category) rows.splice(i, 1);
    }
  }
  rows.sort(
    (a, b) => Number(state.pinned.has(b.row.id)) - Number(state.pinned.has(a.row.id)) || a.rank - b.rank,
  );
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 50;
  return {
    messages: rows.slice(offset, offset + limit).map((r) => r.row),
    total: rows.length,
    threaded: true,
  };
}

/**
 * `mail.listMessages` with `conversations=true`: the threaded list's conversations (a page is `limit` of them), each as its
 * mails of the folder plus the user's own mails of the Sent folder, newest first, one row each.
 */
export function conversationList(
  now: Date,
  query: Parameters<typeof threadedList>[1],
): { messages: In<typeof MessageListItem>[]; total: number; groups: number } {
  // Like the server: by the newest mail of the folder, so that a day heading comes once.
  const threads = threadedList(now, { ...query, offset: 0, limit: 100000 }).messages.sort((a, b) =>
    (b.date ?? '').localeCompare(a.date ?? ''),
  );
  const page = threads.slice(query.offset ?? 0, (query.offset ?? 0) + (query.limit ?? 50));
  const own = accounts.find((a) => a.id === query.accountId);
  const folder = own ? (query.folder ?? 'INBOX') : unifiedFolder(query.folder);
  const messages = page.flatMap((row) => {
    const all = live().filter((m) => m.threadId === row.thread_id && (!own || m.account.id === own.id));
    const listed = all.filter((m) => folderOf(m) === folder);
    const context = all.filter((m) => folderOf(m) === 'Sent' && folderOf(m) !== folder);
    const count = live().filter((m) => m.threadId === row.thread_id).length;
    return [...listed, ...context]
      .sort((a, b) => dateOf(b, now).localeCompare(dateOf(a, now)))
      .map(
        (m): In<typeof MessageListItem> => ({
          ...base(m, now),
          category: state.category.get(m.id) ?? null,
          ...unsubscribe(m),
          is_bulk: null,
          reaction_emoji: null,
          has_contact_photo: false,
          conversation: {
            thread_id: row.thread_id,
            count,
            subject: row.subject,
            role: listed.includes(m) ? 'folder' : 'sent',
            more: false,
          },
        }),
      );
  });
  return { messages, total: threads.length, groups: page.length };
}

/** `mail.categoryCounts`: the INBOX rows of the account (every account when none), by category. */
export function categoryCounts(accountId?: string | null): {
  counts: Record<string, number>;
  totals: Record<string, number>;
} {
  const counts: Record<string, number> = {};
  const totals: Record<string, number> = {};
  for (const m of live()) {
    if (folderOf(m) !== 'INBOX' || (accountId && m.account.id !== accountId)) continue;
    const c = state.category.get(m.id) ?? 'primary';
    totals[c] = (totals[c] ?? 0) + 1;
    if (!isRead(m)) counts[c] = (counts[c] ?? 0) + 1;
  }
  return { counts, totals };
}

/** `mail.listMessages` without `threaded`: one row per message, in the threaded list's order, newest first. */
export function flatList(
  now: Date,
  query: {
    accountId?: string | null;
    folder?: string | null;
    category?: string | null;
    label?: string | null;
    offset?: number;
    limit?: number;
  },
): { messages: In<typeof MessageListItem>[]; total: number } {
  const own = accounts.find((a) => a.id === query.accountId);
  const folder = own ? (query.folder ?? 'INBOX') : unifiedFolder(query.folder);
  const rows = live()
    .filter((m) => inScope(m, folder, query) && (!own || m.account.id === own.id))
    .filter((m) => !query.category || (state.category.get(m.id) ?? 'primary') === query.category)
    .filter((m) => !query.label || hasLabel(m, query.label))
    .sort(
      (a, b) =>
        Number(state.pinned.has(b.id)) - Number(state.pinned.has(a.id)) ||
        a.rank - b.rank ||
        dateOf(b, now).localeCompare(dateOf(a, now)),
    )
    .map(
      (m): In<typeof MessageListItem> => ({
        ...base(m, now),
        category: state.category.get(m.id) ?? null,
        ...unsubscribe(m),
        is_bulk: null,
        reaction_emoji: null,
        has_contact_photo: false,
      }),
    );
  const offset = query.offset ?? 0;
  return { messages: rows.slice(offset, offset + (query.limit ?? 50)), total: rows.length };
}

/** `mail.getThread`: every message of the thread, oldest first. */
export function thread(now: Date, threadId: string): { messages: In<typeof ThreadMessage>[] } {
  const messages = live()
    .filter((m) => m.threadId === threadId)
    .sort((a, b) => dateOf(a, now).localeCompare(dateOf(b, now)))
    .map(
      (m): In<typeof ThreadMessage> => ({
        ...base(m, now),
        thread_id: m.threadId,
        category: state.category.get(m.id) ?? null,
        ...unsubscribe(m),
        unsubscribed_at: null,
        is_bulk: null,
        reaction_emoji: null,
        is_draft: false,
        in_trash: false,
      }),
    );
  return { messages };
}

export function detail(now: Date, m: Mail): In<typeof MessageDetail> {
  return {
    ...base(m, now),
    thread_id: m.threadId,
    category: state.category.get(m.id) ?? null,
    ...unsubscribe(m),
    unsubscribed_at: state.unsubscribed.get(m.id) === 'done' ? now.toISOString() : null,
    unsubscribe_state: state.unsubscribed.get(m.id) ?? null,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** `mail.getAttachmentScan`: the scan the fixture gives each attachment, `ok` when it gives none. */
export function attachmentScan(m: Mail): In<typeof AttachmentScanResponse> {
  return {
    attachments: (m.attachments ?? []).map((a) => ({
      part: a.part,
      ...(m.scans?.[a.part] ?? { verdict: 'ok', reasons: [], scanned: true }),
    })),
  };
}

export function body(m: Mail): In<typeof MessageBody> {
  return {
    html: m.html ?? m.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join(''),
    darkCss: null,
    lightOnly: false,
    inlineImagesFitted: false,
    text: m.paragraphs.join('\n\n'),
    attachments: (m.attachments ?? []).map((a) => ({
      ...a,
      encoding: 'base64',
      disposition: 'attachment',
      ...(m.risks ? { risk: m.risks[a.part] ?? null } : {}),
    })),
    pgp: m.pgp ?? null,
    hasBlockedRemoteImages: !!m.remoteImages,
    remoteImagesBlocked: true,
    remoteImagesProxied: false,
    trackersBlocked: m.trackers ? m.trackers.pixels + m.trackers.links : 0,
    ...(m.trackers ? { trackersBlockedByKind: m.trackers } : {}),
    senderEmail: m.remoteImages ? m.fromEmail : null,
    senderName: null,
    forwardedFromEmail: null,
    forwardedFromName: null,
    forwardedVia: null,
    bccAddresses: [],
    ...m.safety,
  };
}

/**
 * The render route's document, as asked on issue #49: the sanitized body in a page of its own, dark
 * (transparent, `color-scheme: dark`) or light (its own white canvas). Styled like the mockup's body text.
 */
export function renderDocument(
  m: Mail,
  theme: 'dark' | 'light',
  fontUrl: string,
  remoteImages = false,
): string {
  const dark = theme === 'dark';
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="color-scheme" content="${theme}"><style>
@font-face{font-family:"Inter Variable";font-style:normal;font-weight:100 900;src:url(${fontUrl}) format("woff2-variations")}
html{color-scheme:${theme};background:${dark ? 'transparent' : '#ffffff'}}
body{margin:0;display:flex;flex-direction:column;gap:14px;font:15px/1.65 "Inter Variable",Inter,system-ui,sans-serif;color:${dark ? '#d4d7dc' : '#1f2329'};-webkit-font-smoothing:antialiased}
p{margin:0}
</style></head><body>${body(m).html}${remoteImages && m.remoteImages ? '<p>[image distante chargée]</p>' : ''}</body></html>`;
}

/** The favicons of the mockup's senders, drawn as it draws them: a letter on the brand's colour. */
export const favicons: Record<string, { bg: string; fg: string; letter: string }> = {
  'raiffeisen.ch': { bg: '#e30613', fg: '#ffffff', letter: 'R' },
  'post.ch': { bg: '#ffcc00', fg: '#07080a', letter: 'P' },
  'recraft.ai': { bg: '#eceef1', fg: '#07080a', letter: 'R' },
  'boardgamearena.com': { bg: '#3d7bd9', fg: '#ffffff', letter: 'B' },
  'vercel.com': { bg: '#eceef1', fg: '#07080a', letter: '▲' },
};

export function faviconSvg(domain: string): string | null {
  const f = favicons[domain];
  if (!f) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" fill="${f.bg}"/><text x="16" y="20.5" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="13" font-weight="700" fill="${f.fg}">${f.letter}</text></svg>`;
}

export function setRead(messageId: string, read: boolean) {
  state.read.set(messageId, read);
}

export function setStarred(messageId: string, starred: boolean) {
  state.starred.set(messageId, starred);
}

export function removeMail(messageId: string) {
  state.gone.add(messageId);
}

export type ThreadInFolder = { threadId: string; folder: string; accountId?: string };

/** The live mails of a conversation in one folder, of one account or of every account (the unified inbox). */
export function threadInFolder(t: ThreadInFolder): string[] {
  return live()
    .filter(
      (m) =>
        m.threadId === t.threadId &&
        folderOf(m) === t.folder &&
        (!t.accountId || m.account.id === t.accountId),
    )
    .map((m) => m.id);
}

export function moveMail(messageId: string, folder: string) {
  state.folder.set(messageId, folder);
}

/**
 * A move to another account (`mail.bulkMoveToAccount`): the message leaves its account and a copy with a new id
 * lands in `folder` of `accountId`, read and starred as it was. The new id, or null for an unknown message or account.
 */
export function moveMailToAccount(messageId: string, accountId: string, folder: string): string | null {
  const m = findMail(messageId);
  const to = accounts.find((a) => a.id === accountId);
  if (!m || !to) return null;
  const copy: Mail = { ...m, id: id(90_000 + state.copies.length), account: to, folder };
  state.read.set(copy.id, isRead(m));
  state.starred.set(copy.id, isStarred(m));
  state.copies.push(copy);
  state.gone.add(messageId);
  return copy.id;
}

/** A folder moved or renamed on the server: its mail, and its subfolders' mail, follow it. */
export function repathFolderMail(accountId: string, oldPath: string, newPath: string) {
  for (const m of live()) {
    const f = folderOf(m);
    if (m.account.id !== accountId || (f !== oldPath && !f.startsWith(`${oldPath}/`))) continue;
    state.folder.set(m.id, newPath + f.slice(oldPath.length));
  }
}

/** Every message of one folder read (`mail.markAllRead`); the ids changed. */
export function markFolderRead(accountId: string, folder: string): string[] {
  const changed = live().filter((m) => m.account.id === accountId && folderOf(m) === folder);
  for (const m of changed) state.read.set(m.id, true);
  return changed.map((m) => m.id);
}

export function snoozeMail(messageId: string, until: string) {
  const m = findMail(messageId);
  if (!m) return;
  state.snoozed.set(messageId, { until, from: folderOf(m) });
  state.folder.set(messageId, 'Snoozed');
}

export function unsnoozeMail(messageId: string): boolean {
  const snooze = state.snoozed.get(messageId);
  if (!snooze) return false;
  state.snoozed.delete(messageId);
  state.folder.set(messageId, snooze.from);
  return true;
}

export function unsubscribeMail(
  messageId: string,
  to: 'done' | 'page' | 'mail' | 'failed' | 'unknown' = 'done',
) {
  state.unsubscribed.set(messageId, to);
}

export function snoozedCount(): number {
  return state.snoozed.size;
}

/** The Snoozed view: flat, soonest wake-up first, each row with its `snooze_until`. */
export function snoozedList(now: Date): { messages: In<typeof MessageListItem>[]; total: number } {
  const messages = live()
    .filter((m) => state.snoozed.has(m.id))
    .sort((a, b) =>
      (state.snoozed.get(a.id)?.until ?? '').localeCompare(state.snoozed.get(b.id)?.until ?? ''),
    )
    .map(
      (m): In<typeof MessageListItem> => ({
        ...base(m, now),
        category: state.category.get(m.id) ?? null,
        ...unsubscribe(m),
        is_bulk: null,
        reaction_emoji: null,
        has_contact_photo: false,
        snooze_until: state.snoozed.get(m.id)?.until ?? null,
        snoozed_folder: 'Snoozed',
      }),
    );
  return { messages, total: messages.length };
}

/** The raw header block of `mail.getHeaders`. */
export function headers(now: Date, m: Mail): string {
  return [
    `From: ${m.fromName} <${m.fromEmail}>`,
    `To: ${m.to.map((a) => a.email).join(', ')}`,
    `Subject: ${m.subject}`,
    `Date: ${new Date(dateOf(m, now)).toUTCString()}`,
    `Message-ID: ${base(m, now).message_id}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
  ].join('\r\n');
}

/** `search.messages`: the words and the `from:`, `to:`, `subject:`, `has:attachment`, `is:` operators of the spec. */
export function searchResults(
  now: Date,
  q: string,
  opts: { accountId?: string | null; folder?: string | null; offset?: number; limit?: number },
): { messages: (ReturnType<typeof base> & { thread_id: string })[]; query: string } {
  const words: string[] = [];
  const tests: ((m: Mail) => boolean)[] = [];
  for (const token of q.match(/(?:[^\s"]+:"[^"]*"|"[^"]*"|\S+)/g) ?? []) {
    const negate = token.startsWith('-');
    const raw = (negate ? token.slice(1) : token).replaceAll('"', '').toLowerCase();
    const [key, ...rest] = raw.split(':');
    const value = rest.join(':');
    let test: ((m: Mail) => boolean) | null = null;
    if (!value) {
      if (raw.length > 1) words.push(raw);
      continue;
    }
    if (key === 'from') test = (m) => `${m.fromName} ${m.fromEmail}`.toLowerCase().includes(value);
    else if (key === 'to')
      test = (m) => m.to.some((a) => `${a.name} ${a.email}`.toLowerCase().includes(value));
    else if (key === 'subject') test = (m) => m.subject.toLowerCase().includes(value);
    else if (key === 'label') {
      const def = state.labelDefs.find((l) => l.name.toLowerCase() === value);
      test = (m) => (def ? hasLabel(m, def.id) : false);
    } else if (key === 'has') test = (m) => (m.attachments?.length ?? 0) > 0;
    else if (key === 'is' && value === 'unread') test = (m) => !isRead(m);
    else if (key === 'is' && value === 'read') test = isRead;
    else if (key === 'is' && value === 'starred') test = isStarred;
    else if ((key === 'after' || key === 'before') && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const day = new Date(`${value}T00:00:00`).getTime();
      test = (m) =>
        key === 'after'
          ? new Date(dateOf(m, now)).getTime() >= day
          : new Date(dateOf(m, now)).getTime() < day;
    } else if (key === 'in') test = (m) => m.folder.toLowerCase().endsWith(value) || value === 'all';
    else words.push(raw);
    if (test) {
      const t = test;
      tests.push(negate ? (m) => !t(m) : t);
    }
  }
  // The server's scope: the account when one is given (else every account), the `folder` parameter when there is
  // one, else every folder but Trash (an `in:` operator names its folder itself).
  const named = /(^|\s)-?in:/i.test(q);
  const scoped = live().filter(
    (m) =>
      (!opts.accountId || m.account.id === opts.accountId) &&
      (opts.folder ? folderOf(m) === opts.folder : named || folderOf(m) !== 'Trash'),
  );
  const hits = scoped.filter(
    (m) =>
      tests.every((t) => t(m)) &&
      words.every((w) =>
        `${m.subject} ${m.fromName} ${m.fromEmail} ${m.snippet} ${m.paragraphs.join(' ')}`
          .toLowerCase()
          .includes(w),
      ),
  );
  const offset = opts.offset ?? 0;
  const limit = opts.limit ?? 50;
  const rows = hits
    .sort((a, b) => dateOf(b, now).localeCompare(dateOf(a, now)))
    .slice(offset, offset + limit);
  return { messages: rows.map((m) => ({ ...base(m, now), thread_id: m.threadId })), query: q };
}

/** More files than the open mail has, for the attachments view: held by messages that exist. */
const extraFiles: { mail: number; part: string; filename: string; type: string; size: number }[] = [
  { mail: 7101, part: '2', filename: 'calendrier-avent.pdf', type: 'application/pdf', size: 880 * 1024 },
  { mail: 7101, part: '3', filename: 'affiche.jpg', type: 'image/jpeg', size: 410 * 1024 },
  { mail: 7102, part: '2', filename: 'bordereau.pdf', type: 'application/pdf', size: 96 * 1024 },
  {
    mail: 7102,
    part: '3',
    filename: 'releve-janvier.xlsx',
    type: 'application/vnd.ms-excel',
    size: 54 * 1024,
  },
  { mail: 7103, part: '2', filename: 'sauvegarde.zip', type: 'application/zip', size: 3 * 1024 * 1024 },
  { mail: 7103, part: '3', filename: 'notes.docx', type: 'application/msword', size: 31 * 1024 },
];

/** `mail.listAttachments` (asked on #49): every file of the live messages, newest message first. */
export function listAttachments(
  now: Date,
  query: { accountId?: string | null; kind?: string | null; offset?: number; limit?: number },
) {
  const rows = live()
    .filter((m) => !query.accountId || m.account.id === query.accountId)
    .flatMap((m) => {
      const own = (m.attachments ?? []).map((a) => ({ ...a }));
      const more = extraFiles.filter((f) => id(f.mail) === m.id);
      return [...own, ...more].map((a) => ({
        messageId: m.id,
        accountId: m.account.id,
        folder: folderOf(m),
        part: a.part,
        filename: a.filename,
        type: a.type,
        size: a.size,
        subject: m.subject,
        from_name: m.fromName,
        from_email: m.fromEmail,
        date: dateOf(m, now),
      }));
    })
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 50;
  return { attachments: rows.slice(offset, offset + limit), total: rows.length };
}
