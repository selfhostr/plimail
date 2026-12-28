import { type SeedKey, seedMessageId } from '../seed.ts';
import { NO_ID, seeded } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const id = (key: SeedKey) => async (ctx: Ctx) => ({ id: (await seeded(ctx, key)).id });

/** The thread of a seeded message (by default the plain one and its reply). Flat list rows carry no thread_id. */
export async function threadId(ctx: Ctx, key: SeedKey = 'reply'): Promise<string> {
  const resolved = await ctx.http.get('/api/mail/resolve-message', {
    query: { ref: seedMessageId(ctx.runId, key), accountId: ctx.account.id },
  });
  const thread = (resolved.body as { thread_id?: string | null } | undefined)?.thread_id;
  if (!thread) throw new Error(`the seeded ${key} resolves without a thread_id (${resolved.status})`);
  return thread;
}

/** The IMAP part of an attachment of a seeded message (`attachment` by default), read from its body. */
async function attachmentPart(
  ctx: Ctx,
  filename: string,
  key: SeedKey = 'attachment',
): Promise<{ id: string; part: string }> {
  const { id: messageId } = await seeded(ctx, key);
  const body = await ctx.http.get(`/api/mail/messages/${messageId}/body`);
  const attachments = (body.body as { attachments?: { part: string; filename: string }[] }).attachments ?? [];
  const found = attachments.find((a) => a.filename === filename);
  if (!found) throw new Error(`no ${filename} in the attachments of the seeded message (${body.status})`);
  return { id: messageId, part: found.part };
}

/** Fixtures of the mail-read routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'mail.listFolders': { params: (ctx) => ({ id: ctx.account.id }) },
  'mail.listMessages': [
    { name: 'inbox', query: (ctx) => ({ accountId: ctx.account.id, folder: 'INBOX', limit: 50 }) },
    { name: 'threaded', query: (ctx) => ({ accountId: ctx.account.id, folder: 'INBOX', threaded: 'true' }) },
    { name: 'unified', query: { folder: 'INBOX' } },
    { name: 'bad sort', query: { folder: 'INBOX', sort: 'size' }, invalidInput: true, expectStatus: 400 },
  ],
  'mail.newsletterMessages': [
    {
      // The seeded html message is the sender's mail with a List-Unsubscribe.
      name: 'one sender',
      query: (ctx) => ({ accountId: ctx.account.id, address: 'sender@contract.plimail.test', to: 'archive' }),
      after: (_ctx, body) => {
        if ((body as { ids: string[] }).ids.length === 0) throw new Error('no mail of the seeded sender');
      },
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'no sender',
      query: (ctx) => ({ accountId: ctx.account.id }),
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'unknown account',
      query: { accountId: NO_ID, address: 'sender@contract.plimail.test', to: 'archive' },
      expectStatus: 404,
      legacySkip: 'new route: the old backend has none',
    },
  ],
  'mail.categoryCounts': { query: (ctx) => ({ accountId: ctx.account.id }) },
  'mail.getThread': [
    { name: 'ok', query: async (ctx) => ({ id: await threadId(ctx) }) },
    { name: 'no id', query: {}, invalidInput: true, expectStatus: 400 },
  ],
  'mail.getThreadByPath': { params: async (ctx) => ({ threadId: await threadId(ctx) }) },
  'mail.getMessage': [
    { name: 'plain', params: id('plain') },
    { name: 'attachment', params: id('attachment') },
  ],
  'mail.messageByMessageId': [
    {
      name: 'bare, domain upper-cased',
      query: (ctx) => {
        const [left, domain] = seedMessageId(ctx.runId, 'plain').slice(1, -1).split('@');
        return { messageId: `${left}@${domain?.toUpperCase()}` };
      },
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'empty',
      query: { messageId: '' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'unknown',
      query: { messageId: '<nobody@contract.plimail.test>' },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'mail.resolveMessage': [
    { name: 'message-id', query: (ctx) => ({ ref: seedMessageId(ctx.runId, 'plain') }) },
    {
      name: 'row id',
      query: async (ctx) => ({ ref: (await seeded(ctx, 'html')).id, accountId: ctx.account.id }),
    },
  ],
  'mail.getBody': [
    { name: 'plain', params: id('plain') },
    { name: 'html', params: id('html') },
    { name: 'attachment', params: id('attachment') },
    { name: 'rich', params: id('rich') },
    { name: 'rich, remote images', params: id('rich'), query: { remoteImages: '1' } },
  ],
  'mail.renderBody': [
    { name: 'html, dark', params: id('html'), legacySkip: 'new route' },
    {
      name: 'rich, dark',
      params: id('rich'),
      query: { theme: 'dark' },
      legacySkip: 'new route',
    },
    {
      name: 'rich, remote images',
      params: id('rich'),
      query: { theme: 'light', remoteImages: '1' },
      legacySkip: 'new route',
    },
    { name: 'attachments only', params: id('media'), legacySkip: 'new route' },
    {
      name: 'plain, light',
      params: id('plain'),
      query: { theme: 'light' },
      legacySkip: 'new route',
    },
    {
      name: 'bad theme',
      params: { id: NO_ID },
      query: { theme: 'sepia' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route',
    },
  ],
  'mail.getHeaders': { params: id('reply') },
  'mail.getBcc': { params: id('plain') },
  'mail.getReactions': { params: id('plain') },
  'mail.getAttachment': [
    { name: 'text', params: (ctx) => attachmentPart(ctx, 'notes.txt') },
    { name: 'image', params: (ctx) => attachmentPart(ctx, 'pixel.png') },
    {
      name: 'image inline',
      params: (ctx) => attachmentPart(ctx, 'pixel.png'),
      query: { inline: '1' },
      expectStatus: 200,
      legacySkip: 'new query: the old backend always answers `attachment`',
    },
    {
      name: 'pdf',
      params: (ctx) => attachmentPart(ctx, 'report.pdf', 'media'),
    },
    {
      name: 'pdf inline',
      params: (ctx) => attachmentPart(ctx, 'report.pdf', 'media'),
      query: { inline: '1' },
      expectStatus: 200,
      legacySkip: 'new query: the old backend always answers `attachment`',
    },
    {
      name: 'png inline, from a message with three attachments',
      params: (ctx) => attachmentPart(ctx, 'pixel.png', 'media'),
      query: { inline: '1' },
      expectStatus: 200,
      legacySkip: 'new query: the old backend always answers `attachment`',
    },
    {
      name: 'range',
      params: (ctx) => attachmentPart(ctx, 'notes.txt'),
      headers: { range: 'bytes=0-3' },
      expectStatus: 206,
      legacySkip: 'new: the old backend ignores Range',
    },
    {
      name: 'range past the end',
      params: (ctx) => attachmentPart(ctx, 'notes.txt'),
      headers: { range: 'bytes=100000-' },
      expectStatus: 416,
      legacySkip: 'new: the old backend ignores Range',
    },
    { name: 'svg', params: (ctx) => attachmentPart(ctx, 'icon.svg', 'media') },
    {
      name: 'svg inline refused',
      params: (ctx) => attachmentPart(ctx, 'icon.svg', 'media'),
      query: { inline: '1' },
      expectStatus: 415,
      legacySkip: 'new query: the old backend always answers `attachment`',
    },
    {
      name: 'text inline refused',
      params: (ctx) => attachmentPart(ctx, 'notes.txt'),
      query: { inline: '1' },
      expectStatus: 415,
      legacySkip: 'new query: the old backend always answers `attachment`',
    },
  ],
  'mail.getAttachmentThumbnail': [
    {
      name: 'png, 128',
      params: (ctx) => attachmentPart(ctx, 'pixel.png'),
      query: { size: '128' },
      expectStatus: 200,
      legacySkip: 'new route (mobile apps): the old backend has none',
    },
    {
      name: 'text refused',
      params: (ctx) => attachmentPart(ctx, 'notes.txt'),
      expectStatus: 415,
      legacySkip: 'new route (mobile apps): the old backend has none',
    },
  ],
  'mail.getAttachmentScan': {
    params: id('attachment'),
    legacySkip: 'new route: the old backend has no attachment scan',
  },
  'mail.getAttachmentsZip': { params: id('attachment') },
  'mail.getImage': [
    {
      name: 'reference not in the message',
      params: id('html'),
      // Not in the message's HTML: the proxy refuses it without fetching anything.
      query: { u: 'https://example.com/not-in-the-message.png' },
      expectStatus: 404,
    },
    { name: 'no reference', params: { id: NO_ID }, query: {}, invalidInput: true, expectStatus: 400 },
  ],
  'mail.getInlineImage': {
    name: 'no signature',
    params: { hash: 'a'.repeat(64) },
    expectStatus: 404,
    legacySkip: 'new route: the old backend puts the images in the body',
  },
  'mail.getRawMessage': { params: id('plain') },
  'search.messages': [
    { name: 'ok', query: (ctx) => ({ q: ctx.runId }) },
    // The engine search (#358) parses the query itself: every case is scoped to the run's messages.
    { name: 'two-letter word', query: (ctx) => ({ q: `${ctx.runId} re` }) },
    { name: 'stop word', query: (ctx) => ({ q: `${ctx.runId} the` }) },
    { name: 'negated word', query: (ctx) => ({ q: `${ctx.runId} -html` }) },
    { name: 'subject operator', query: (ctx) => ({ q: `${ctx.runId} subject:plain` }) },
    { name: 'negated subject', query: (ctx) => ({ q: `${ctx.runId} -subject:plain` }) },
    { name: 'from operator', query: (ctx) => ({ q: `${ctx.runId} from:sender@contract` }) },
    { name: 'quoted from', query: (ctx) => ({ q: `${ctx.runId} from:"contract sender"` }) },
    { name: 'no condition', query: { q: 'in:inbox' } },
    { name: 'query too long', query: { q: 'x'.repeat(501) }, expectStatus: 400 },
  ],
  'search.contacts': [
    { name: 'ok', query: { q: 'contract' } },
    { name: 'query too long', query: { q: 'x'.repeat(501) }, expectStatus: 400 },
  ],
});
