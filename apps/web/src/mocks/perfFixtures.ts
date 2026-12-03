// A large mailbox for the performance scenarios (e2e/perf.spec.ts): 5 accounts of 20 000 messages each in
// their INBOX, 100 000 in all, with a long thread every 50 rows. Nothing is stored: each row, thread and
// message is computed from its index, so the mock costs the page the same few microseconds per row whatever
// the size of the mailbox, and what the scenarios measure is the app. Turned on by `window.__mockPerf`.
import type {
  MailAddress,
  MessageBody,
  MessageDetail,
  ThreadListItem,
  ThreadMessage,
} from '@plimail/contract';
import type { z } from 'zod';
import { accounts, id } from './fixtures.ts';

type In<S extends z.ZodType> = z.input<S>;

export const ACCOUNTS = 5;
/** Thread rows of one account's INBOX. */
export const ROWS_PER_ACCOUNT = 10_000;
/** Every 50th row is a thread of 51 messages: 9 800 single messages + 200 × 51 = 20 000 per account. */
export const LONG_EVERY = 50;
export const LONG_SIZE = 51;
export const MESSAGES =
  ACCOUNTS *
  ((ROWS_PER_ACCOUNT * (LONG_EVERY - 1)) / LONG_EVERY + (ROWS_PER_ACCOUNT / LONG_EVERY) * LONG_SIZE);

/** Message ids: 10 000 000 + the unified row of a thread's newest message, 20 000 000 + row × 100 + n for the others. */
const ROW_BASE = 10_000_000;
const CHILD_BASE = 20_000_000;
/** Two minutes between consecutive rows of the unified INBOX, newest first. */
const STEP_MS = 120_000;

export function active(): boolean {
  return !!(globalThis as { __mockPerf?: boolean }).__mockPerf;
}

const perfAccounts = accounts.slice(0, ACCOUNTS);

const senders = [
  ['Mathieu Favre', 'mathieu@favre.test'],
  ['Raiffeisen', 'noreply@raiffeisen.ch'],
  ['La Poste', 'info@post.ch'],
  ['Vercel', 'notifications@vercel.com'],
  ['Board Game Arena', 'news@boardgamearena.com'],
  ['Claire Rochat', 'claire@rochat.test'],
  ['GitHub', 'notifications@github.test'],
  ['Équipe Recraft', 'hello@recraft.ai'],
] as const;

const subjects = [
  'Rapport hebdomadaire',
  'Votre facture de novembre',
  'Re: migration du serveur',
  'Colis en route',
  'Invitation : revue du sprint',
  'Nouvelle connexion à votre compte',
  'Compte rendu de la réunion',
  'Déploiement terminé',
];

/** The user's changes since the last reset, as the server would remember them. */
const state = { read: new Map<string, boolean>(), starred: new Map<string, boolean>() };

export function resetPerfMock() {
  state.read.clear();
  state.starred.clear();
}

export function setRead(messageId: string, read: boolean) {
  state.read.set(messageId, read);
}

export function setStarred(messageId: string, starred: boolean) {
  state.starred.set(messageId, starred);
}

type Ref = { unified: number; child: number | null };

/** The unified row and the place in its thread of a message id, or null when the id is not one of ours. */
function refOf(messageId: string): Ref | null {
  const n = Number(messageId.slice(-12));
  if (!messageId.startsWith('00000000-0000-4000-8000-') || !Number.isInteger(n)) return null;
  const rows = ACCOUNTS * ROWS_PER_ACCOUNT;
  if (n >= ROW_BASE && n < ROW_BASE + rows) return { unified: n - ROW_BASE, child: null };
  const c = n - CHILD_BASE;
  if (c < 0 || c >= rows * 100) return null;
  const unified = Math.floor(c / 100);
  const child = c % 100;
  return isLong(unified) && child < LONG_SIZE - 1 ? { unified, child } : null;
}

const accountOf = (unified: number) => unified % ACCOUNTS;
const rowInAccount = (unified: number) => Math.floor(unified / ACCOUNTS);
const isLong = (unified: number) => rowInAccount(unified) % LONG_EVERY === 7;
const threadIdOf = (unified: number) => `<perf-${unified}@perf.test>`;

function unifiedOfThread(threadId: string): number | null {
  const m = /^<perf-(\d+)@perf\.test>$/.exec(threadId);
  return m ? Number(m[1]) : null;
}

function account(unified: number) {
  const a = perfAccounts[accountOf(unified)];
  if (!a) throw new Error('no perf account');
  return a;
}

/** A thread's messages, oldest first: the newest is the row's own, the others a minute apart before it. */
function messageIds(unified: number): string[] {
  const own = id(ROW_BASE + unified);
  if (!isLong(unified)) return [own];
  return [...Array.from({ length: LONG_SIZE - 1 }, (_, c) => id(CHILD_BASE + unified * 100 + c)), own];
}

function dateOf(ref: Ref, now: Date): string {
  const newest = now.getTime() - 60_000 - ref.unified * STEP_MS;
  const offset = ref.child === null ? 0 : (LONG_SIZE - 1 - ref.child) * 60_000;
  return new Date(newest - offset).toISOString();
}

function sender(ref: Ref) {
  const [name, email] = senders[(ref.unified * 7 + (ref.child ?? 0) * 3) % senders.length] ?? senders[0];
  return { name, email };
}

function base(ref: Ref, now: Date) {
  const a = account(ref.unified);
  const messageId =
    ref.child === null ? id(ROW_BASE + ref.unified) : id(CHILD_BASE + ref.unified * 100 + ref.child);
  const from = sender(ref);
  const to: In<typeof MailAddress>[] = [{ name: '', email: a.email_address }];
  return {
    id: messageId,
    uid: String(100_000 + rowInAccount(ref.unified) * 100 + (ref.child ?? 99)),
    folder: 'INBOX',
    message_id: `<${messageId}@perf.test>`,
    subject: subjects[ref.unified % subjects.length] ?? '',
    from_name: from.name,
    from_email: from.email,
    to_addresses: to,
    cc_addresses: [],
    reply_to: null,
    in_reply_to: null,
    thread_references: null,
    date: dateOf(ref, now),
    snippet: `Message ${ref.unified}${ref.child === null ? '' : `.${ref.child}`} du jeu de mesure`,
    // The newest tenth is unread, as after a few days away.
    is_read: state.read.get(messageId) ?? ref.unified % 10 !== 0,
    is_starred: state.starred.get(messageId) ?? false,
    has_attachments: false,
    account_id: a.id,
    account_name: a.name,
    account_email: a.email_address,
    account_color: a.color,
    delivery_addresses: null,
  };
}

const unsubscribe = { list_unsubscribe: null, list_unsubscribe_post: null };

function row(unified: number, now: Date): In<typeof ThreadListItem> {
  const own = base({ unified, child: null }, now);
  const ids = messageIds(unified);
  const opener = ids.length > 1 ? base({ unified, child: 0 }, now) : own;
  const unread = ids.filter((m) => !(state.read.get(m) ?? unified % 10 !== 0)).length;
  return {
    ...own,
    subject: opener.subject,
    from_name: opener.from_name,
    from_email: opener.from_email,
    thread_id: threadIdOf(unified),
    reply_from_name: own.from_name,
    reply_from_email: own.from_email,
    reply_subject: ids.length > 1 ? `Re: ${own.subject}` : own.subject,
    category: null,
    ...unsubscribe,
    is_bulk: null,
    reaction_emoji: null,
    has_contact_photo: false,
    message_count: ids.length,
    unread_count: unread,
    others_starred: ids.slice(0, -1).some((m) => state.starred.get(m) ?? false),
  };
}

/** `mail.listMessages` threaded, for the unified INBOX or one account's INBOX; other folders are empty. */
export function threadedList(
  now: Date,
  query: { accountId?: string | null; folder?: string | null; offset?: number; limit?: number },
): { messages: In<typeof ThreadListItem>[]; total: number; threaded: true } {
  const index = query.accountId ? perfAccounts.findIndex((a) => a.id === query.accountId) : -1;
  if (query.accountId && (index < 0 || (query.folder ?? 'INBOX') !== 'INBOX')) {
    return { messages: [], total: 0, threaded: true };
  }
  const total = query.accountId ? ROWS_PER_ACCOUNT : ACCOUNTS * ROWS_PER_ACCOUNT;
  const offset = Math.max(0, query.offset ?? 0);
  const end = Math.min(total, offset + Math.min(500, Math.max(1, query.limit ?? 50)));
  const messages: In<typeof ThreadListItem>[] = [];
  for (let i = offset; i < end; i++) messages.push(row(query.accountId ? i * ACCOUNTS + index : i, now));
  return { messages, total, threaded: true };
}

export function thread(now: Date, threadId: string): { messages: In<typeof ThreadMessage>[] } {
  const unified = unifiedOfThread(threadId);
  if (unified === null) return { messages: [] };
  const children = isLong(unified) ? Array.from({ length: LONG_SIZE - 1 }, (_, c) => c) : [];
  const refs: Ref[] = [...children.map((child) => ({ unified, child })), { unified, child: null }];
  return {
    messages: refs.map((ref) => ({
      ...base(ref, now),
      thread_id: threadIdOf(unified),
      category: null,
      ...unsubscribe,
      unsubscribed_at: null,
      is_bulk: null,
      reaction_emoji: null,
      is_draft: false,
      in_trash: false,
    })),
  };
}

export function has(messageId: string): boolean {
  return refOf(messageId) !== null;
}

export function detail(now: Date, messageId: string): In<typeof MessageDetail> | null {
  const ref = refOf(messageId);
  return ref ? { ...base(ref, now), category: null, ...unsubscribe, unsubscribed_at: null } : null;
}

function paragraphs(messageId: string): string[] {
  return Array.from(
    { length: 12 },
    (_, i) =>
      `Paragraphe ${i + 1} du message ${messageId.slice(-8)} : un corps de taille ordinaire, pour que l'ouverture mesure le rendu d'un vrai mail et pas d'une ligne.`,
  );
}

export function body(messageId: string): In<typeof MessageBody> | null {
  if (!refOf(messageId)) return null;
  const text = paragraphs(messageId);
  return {
    html: text.map((p) => `<p>${p}</p>`).join(''),
    darkCss: null,
    lightOnly: false,
    inlineImagesFitted: false,
    text: text.join('\n\n'),
    attachments: [],
    pgp: null,
    hasBlockedRemoteImages: false,
    remoteImagesBlocked: true,
    remoteImagesProxied: false,
    trackersBlocked: 0,
    senderEmail: null,
    senderName: null,
    forwardedFromEmail: null,
    forwardedFromName: null,
    forwardedVia: null,
    bccAddresses: [],
  };
}

export function renderDocument(messageId: string, theme: 'dark' | 'light'): string | null {
  const b = body(messageId);
  if (!b) return null;
  const dark = theme === 'dark';
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="color-scheme" content="${theme}"><style>
html{color-scheme:${theme};background:${dark ? 'transparent' : '#ffffff'}}
body{margin:0;display:flex;flex-direction:column;gap:14px;font:15px/1.65 system-ui,sans-serif;color:${dark ? '#d4d7dc' : '#1f2329'}}
p{margin:0}
</style></head><body>${b.html}</body></html>`;
}
