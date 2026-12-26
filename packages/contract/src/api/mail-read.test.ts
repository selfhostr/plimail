import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RouteContract } from '../route.ts';
import {
  AttachmentQuery,
  AttachmentScanResponse,
  BodyQuery,
  FlatMessageList,
  MessageBody,
  MessageListResponse,
  mailReadRoutes,
  RENDER_BODY_CSP,
  RENDER_BODY_FONT_PATH,
  RenderBodyQuery,
  ThreadedMessageList,
} from './mail-read.ts';

const specPath = new URL('../../../../specs/api/mail-read.md', import.meta.url);
const spec = readFileSync(specPath, 'utf8');

/** GitHub's heading anchor: lowercase, punctuation dropped, spaces to dashes. */
const anchor = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');

/** The routes as the common contract type, to index them by any status or id. */
const routes: readonly RouteContract[] = mailReadRoutes;

const anchors = new Set(
  spec
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => anchor(line.slice(3))),
);

const ACCOUNT = '3f2b8c1e-6a4d-4f0b-9c7e-2d1a5b8e9f10';
const OTHER_ACCOUNT = '8a7c6e5d-4b3a-4c2d-8e1f-0a9b8c7d6e5f';
const MESSAGE = '7f0c2a52-3b7e-4c11-9d1e-2b6f0a9c4e10';
const FOLDER = 'c4d5e6f7-1a2b-4c3d-8e4f-5a6b7c8d9e0f';

const account = {
  account_id: ACCOUNT,
  account_name: 'Work',
  account_email: 'me@example.test',
  account_color: '#6366f1',
};

const row = {
  id: MESSAGE,
  uid: '4211',
  folder: 'INBOX',
  message_id: '<a1b2c3@mail.example.test>',
  subject: 'Quarterly report',
  from_name: 'Alice',
  from_email: 'alice@example.test',
  to_addresses: [{ name: '', email: 'me@example.test' }],
  cc_addresses: [],
  reply_to: [],
  in_reply_to: null,
  thread_references: null,
  date: '2026-11-30T09:12:00.000Z',
  snippet: 'Here is the report for Q3...',
  is_read: false,
  is_starred: false,
  has_attachments: true,
  ...account,
  delivery_addresses: ['me@example.test'],
};

const listRow = {
  ...row,
  category: null,
  list_unsubscribe: null,
  list_unsubscribe_post: null,
  is_bulk: false,
  reaction_emoji: null,
  has_contact_photo: false,
};

const threadRow = {
  ...listRow,
  thread_id: '<a1b2c3@mail.example.test>',
  from_name: 'Alice',
  from_email: 'alice@example.test',
  reply_from_name: 'Bob',
  reply_from_email: 'bob@example.test',
  reply_subject: 'Re: Quarterly report',
  message_count: 2,
  unread_count: 1,
  others_starred: false,
};

const detail = {
  ...row,
  category: null,
  list_unsubscribe: '<mailto:unsubscribe@example.test>',
  list_unsubscribe_post: null,
  unsubscribed_at: null,
};

const body = {
  html: '<div><p>Hello</p></div>',
  darkCss: null,
  lightOnly: false,
  inlineImagesFitted: false,
  text: 'Hello',
  attachments: [
    {
      part: '2',
      filename: 'invoice.pdf',
      type: 'application/pdf',
      encoding: 'base64',
      size: 48213,
      disposition: 'attachment',
    },
  ],
  pgp: null,
  hasBlockedRemoteImages: true,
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

/** At least one realistic response per route, shaped as the old backend sends it. */
const examples: Record<string, Array<{ status: number; body: unknown }>> = {
  'mail.listFolders': [
    {
      status: 200,
      body: [
        {
          id: FOLDER,
          account_id: ACCOUNT,
          path: 'INBOX',
          name: 'INBOX',
          delimiter: '/',
          special_use: null,
          no_select: false,
          uid_validity: '1700000000',
          total_count: 340,
          unread_count: 12,
          cached_total_count: 338,
          cached_unread_count: 12,
          counts_known: true,
          counts_stale: false,
          server_counts_at: '2026-11-30T09:12:00.000Z',
          status_attempt_revision: '8812',
        },
        {
          id: 'd5e6f7a8-2b3c-4d4e-9f5a-6b7c8d9e0f1a',
          account_id: ACCOUNT,
          path: 'Archive',
          name: 'Archive',
          delimiter: '/',
          special_use: '\\Archive',
          no_select: false,
          total_count: null,
          unread_count: null,
          cached_total_count: 0,
          cached_unread_count: 0,
          counts_known: false,
          counts_stale: true,
          server_counts_at: null,
          status_attempt_revision: null,
          // the new backend: left out of the sync by the user
          synced: false,
        },
      ],
    },
    { status: 404, body: { error: 'Account not found' } },
  ],
  'mail.newsletters': [
    {
      status: 200,
      body: {
        senders: [
          {
            accountId: ACCOUNT,
            address: 'news@shop.example',
            name: 'Shop',
            count: 6,
            read: 2,
            lastAt: '2026-12-01T08:00:00.000Z',
            lastMessageId: OTHER_ACCOUNT,
            method: 'page',
            site: 'shop.example',
            doubtful: false,
            unchecked: true,
            recipients: ['me@example.org'],
            state: null,
            stateAt: null,
            writesAgain: null,
            blocked: false,
          },
        ],
        truncated: false,
      },
    },
    { status: 429, body: { error: 'Too many requests, try again in a minute' } },
  ],
  'mail.newsletterMessages': [
    { status: 200, body: { ids: [ACCOUNT] } },
    { status: 404, body: { error: 'Account not found' } },
  ],
  'mail.unreadCounts': [
    {
      status: 200,
      body: {
        total: 12,
        byAccount: { [ACCOUNT]: 12, [OTHER_ACCOUNT]: null },
        snapshots: {
          [ACCOUNT]: {
            totalCount: 340,
            revision: '8812',
            attemptRevision: '8812',
            observedAt: '2026-11-30T09:12:00.000Z',
            stale: false,
            known: true,
          },
          [OTHER_ACCOUNT]: {
            totalCount: null,
            revision: '0',
            attemptRevision: '0',
            observedAt: null,
            stale: true,
            known: false,
          },
        },
        complete: false,
        snoozed: 0,
        scheduled: { pending: 1, attention: 0 },
      },
    },
  ],
  'mail.categoryCounts': [
    { status: 200, body: { counts: {}, totals: {} } },
    { status: 200, body: { counts: { primary: 3, newsletter: 7 }, totals: { primary: 40, newsletter: 90 } } },
    { status: 400, body: { error: 'Invalid account id' } },
  ],
  'mail.listMessages': [
    { status: 200, body: { messages: [listRow], total: 338 } },
    {
      status: 200,
      body: {
        messages: [{ ...listRow, snooze_until: '2026-12-02T08:00:00.000Z', snoozed_folder: 'Snoozed' }],
        total: 1,
      },
    },
    { status: 200, body: { messages: [threadRow], total: 120, threaded: true } },
    { status: 200, body: { messages: [], total: 0 } },
    {
      status: 200,
      body: {
        messages: [listRow],
        total: 338,
        nextCursor:
          'eyJ0IjowLCJhIjowLCJmIjowLCJkIjoiMjAyNi0xMS0wNVQwODowMDowMC4xMjM0NTZaIiwiayI6IjZmMWMxYTU0LThjN2UtNGM1NS05ZDQzLTFiMWYwYjZhN2YxMCJ9',
      },
    },
    { status: 200, body: { messages: [threadRow], total: 120, threaded: true, nextCursor: null } },
    { status: 400, body: { error: 'Invalid sort' } },
    { status: 400, body: { error: 'Invalid cursor' } },
  ],
  'mail.getThread': [
    {
      status: 200,
      body: {
        messages: [
          { ...listRow, thread_id: 'list@x', unsubscribed_at: null, is_draft: false, in_trash: false },
        ],
        truncated: true,
      },
    },
    {
      status: 200,
      body: {
        messages: [
          {
            ...listRow,
            thread_id: null,
            unsubscribed_at: null,
            is_draft: false,
            in_trash: false,
          },
          {
            ...listRow,
            id: 'e1f2a3b4-5c6d-4e7f-8a9b-0c1d2e3f4a5b',
            uid: '88',
            folder: 'Sent',
            message_id: '<reply@example.test>',
            in_reply_to: '<a1b2c3@mail.example.test>',
            thread_id: '<a1b2c3@mail.example.test>',
            unsubscribed_at: null,
            is_read: true,
            is_draft: false,
            in_trash: false,
          },
        ],
      },
    },
    { status: 400, body: { error: 'threadId required' } },
  ],
  'mail.getThreadByPath': [{ status: 200, body: { messages: [] } }],
  'mail.getMessage': [
    { status: 200, body: detail },
    { status: 400, body: { error: 'Invalid message ID' } },
    { status: 404, body: { error: 'Message not found' } },
  ],
  'mail.messageByMessageId': [
    {
      status: 200,
      body: {
        id: '7d4c1c2e-8f61-4e0a-9a43-2c1b5f7e9d10',
        accountId: '0f8fad5b-d9cb-469f-a165-70867728950e',
        folder: 'INBOX',
        subject: 'Quarterly report',
      },
    },
    {
      status: 200,
      body: {
        id: '7d4c1c2e-8f61-4e0a-9a43-2c1b5f7e9d10',
        accountId: '0f8fad5b-d9cb-469f-a165-70867728950e',
        folder: 'Archive',
        subject: null,
      },
    },
    { status: 400, body: { error: 'Invalid messageId' } },
    { status: 404, body: { error: 'Message not found' } },
  ],
  'mail.resolveMessage': [
    { status: 200, body: { ...detail, thread_id: '<a1b2c3@mail.example.test>' } },
    { status: 400, body: { error: 'Missing ref' } },
  ],
  'mail.getBody': [
    { status: 200, body },
    {
      status: 200,
      body: {
        ...body,
        html: null,
        attachments: [],
        hasBlockedRemoteImages: false,
        remoteImagesBlocked: false,
        remoteImagesProxied: true,
        trackersBlocked: 2,
        senderEmail: 'list@lists.example.test',
        senderName: 'Example list',
        bccAddresses: [{ name: 'Carol', email: 'carol@example.test' }],
      },
    },
    { status: 204, body: undefined },
    {
      status: 503,
      body: {
        error: 'The mail server is temporarily throttling access. Please wait a few minutes and try again.',
        throttled: true,
      },
    },
    { status: 504, body: { error: 'This message is taking too long to load.', timeout: true } },
  ],
  'mail.renderBody': [
    {
      status: 200,
      body: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Hi</p></body></html>',
    },
    { status: 400, body: { error: 'Invalid query: theme: Invalid option' } },
    { status: 404, body: { error: 'Message not found' } },
    {
      status: 503,
      body: {
        error: 'The mail server could not be reached. Please try again in a moment.',
        unreachable: true,
      },
    },
  ],
  'mail.getHeaders': [
    {
      status: 200,
      body: {
        headers: 'From: Alice <alice@example.test>\r\nSubject: Quarterly report\r\n',
        subject: 'Quarterly report',
      },
    },
  ],
  'mail.getBcc': [
    { status: 200, body: { bcc: [{ name: '', email: 'hidden@example.test' }] } },
    { status: 502, body: { error: "Could not read this draft's Bcc recipients from the mail server." } },
  ],
  'mail.getReactions': [
    {
      status: 200,
      body: {
        reactions: [
          {
            id: 'f0e1d2c3-b4a5-4968-8776-655443322110',
            uid: '91',
            folder: 'INBOX',
            account_id: ACCOUNT,
            message_id: '<reaction@example.test>',
            in_reply_to: '<a1b2c3@mail.example.test>',
            from_name: 'Bob',
            from_email: 'bob@example.test',
            date: '2026-11-30T10:00:00.000Z',
            is_read: true,
            reaction_emoji: '\u{1F44D}',
          },
        ],
      },
    },
  ],
  'mail.getAttachment': [
    { status: 200, body: new Uint8Array([0x25, 0x50, 0x44, 0x46]) },
    { status: 413, body: { error: 'Attachment exceeds the 50 MB download limit.' } },
    { status: 415, body: { error: 'Not previewable' } },
    { status: 206, body: new Uint8Array([0x44, 0x46]) },
    { status: 304, body: undefined },
    { status: 416, body: { error: 'Range not satisfiable' } },
  ],
  'mail.getAttachmentThumbnail': [
    { status: 200, body: new Uint8Array([0xff, 0xd8, 0xff, 0xdb]) },
    { status: 304, body: undefined },
    { status: 413, body: { error: 'Image too large for a thumbnail' } },
    { status: 415, body: { error: 'Not thumbnailable' } },
    { status: 503, body: { error: 'Thumbnails are busy, try again shortly' } },
  ],
  'mail.getAttachmentScan': [
    {
      status: 200,
      body: {
        attachments: [
          { part: '2', verdict: 'ok', reasons: [], scanned: true },
          { part: '3', verdict: 'warn', reasons: ['riskyExtension', 'macros'], scanned: true },
          {
            part: '4',
            verdict: 'danger',
            reasons: ['doubleExtension', 'dangerousExtension'],
            scanned: false,
          },
        ],
      },
    },
    { status: 200, body: { attachments: [] } },
    { status: 404, body: { error: 'Message not found' } },
  ],
  'mail.getAttachmentsZip': [
    { status: 200, body: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) },
    { status: 404, body: { error: 'No attachments' } },
  ],
  'mail.getImage': [
    { status: 200, body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    { status: 304, body: undefined },
    { status: 404, body: undefined },
  ],
  'mail.getInlineImage': [
    { status: 200, body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    { status: 304, body: undefined },
    { status: 404, body: undefined },
  ],
  'mail.getRawMessage': [
    { status: 200, body: new Uint8Array([0x46, 0x72, 0x6f, 0x6d]) },
    { status: 413, body: { error: 'Message source exceeds the 150 MB download limit.' } },
    { status: 429, body: { error: 'A message source is already being downloaded, try again shortly' } },
  ],
  'search.messages': [
    {
      status: 200,
      body: { messages: [{ ...row, thread_id: null }], query: 'from:alice report ' },
    },
    { status: 200, body: { messages: [] } },
    { status: 429, body: { error: 'Too many search requests. Try again shortly.' } },
    { status: 503, body: { error: 'Search took too long. Try a more specific query.' } },
  ],
  'search.contacts': [
    {
      status: 200,
      body: {
        contacts: [
          { email: 'alice@example.test', name: 'Alice' },
          { email: 'bob@example.test', name: null },
        ],
      },
    },
  ],
};

describe('mailReadRoutes', () => {
  it('has unique ids', () => {
    const ids = mailReadRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has unique method and path pairs', () => {
    const keys = mailReadRoutes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(mailReadRoutes.map((r) => [r.id, r] as const))('%s points at a spec anchor', (_id, route) => {
    const [file, hash] = route.spec.split('#');
    expect(file).toBe('specs/api/mail-read.md');
    expect(anchors.has(hash ?? '')).toBe(true);
    expect(hash).toBe(anchor(route.id));
  });

  it.each(routes.map((r) => [r.id, r] as const))('%s accepts its examples', (id, route) => {
    const cases = examples[id];
    expect(cases?.length).toBeGreaterThan(0);
    for (const { status, body: example } of cases ?? []) {
      const schema = route.responses[status];
      expect(schema, `${id} documents ${status}`).toBeDefined();
      const result = schema?.safeParse(example);
      expect(result?.success, `${id} ${status}: ${result?.error?.message}`).toBe(true);
    }
  });

  it('has no example for a route that does not exist', () => {
    const ids = new Set<string>(routes.map((r) => r.id));
    expect(Object.keys(examples).filter((id) => !ids.has(id))).toEqual([]);
  });
});

describe('message list shapes', () => {
  it('tells a flat page from a threaded one', () => {
    expect(FlatMessageList.safeParse({ messages: [threadRow], total: 1, threaded: true }).success).toBe(
      false,
    );
    expect(ThreadedMessageList.safeParse({ messages: [listRow], total: 1 }).success).toBe(false);
    const threaded = MessageListResponse.parse({ messages: [threadRow], total: 1, threaded: true });
    expect(threaded.threaded).toBe(true);
  });

  it('takes nextCursor as a string, null at the end, or absent (offset-only lists)', () => {
    for (const nextCursor of ['abc', null, undefined]) {
      expect(FlatMessageList.safeParse({ messages: [listRow], total: 1, nextCursor }).success).toBe(true);
    }
    expect(FlatMessageList.safeParse({ messages: [listRow], total: 1, nextCursor: 3 }).success).toBe(false);
  });

  it('refuses a numeric uid: node-postgres sends BIGINT as a string', () => {
    expect(FlatMessageList.safeParse({ messages: [{ ...listRow, uid: 4211 }], total: 1 }).success).toBe(
      false,
    );
  });

  it('requires the threaded row counts', () => {
    const { message_count: _drop, ...withoutCount } = threadRow;
    expect(
      ThreadedMessageList.safeParse({ messages: [withoutCount], total: 1, threaded: true }).success,
    ).toBe(false);
  });

  it('keeps extra fields the frontend does not read', () => {
    const parsed = FlatMessageList.safeParse({ messages: [{ ...listRow, extra: 1 }], total: 1 });
    expect(parsed.success).toBe(true);
  });
});

describe('message body shape', () => {
  it('requires every field the reading pane reads', () => {
    for (const key of Object.keys(body)) {
      const { [key]: _drop, ...partial } = body as Record<string, unknown>;
      expect(MessageBody.safeParse(partial).success, key).toBe(false);
    }
  });

  it('accepts the old backend pgp values and the V1.1 null', () => {
    for (const pgp of ['encrypted', 'signed', null]) {
      expect(MessageBody.safeParse({ ...body, pgp }).success).toBe(true);
    }
  });
});

describe('inlineImages', () => {
  it('is `url` or absent, for the body and for its page', () => {
    for (const query of [BodyQuery, RenderBodyQuery]) {
      expect(query.safeParse({}).success).toBe(true);
      expect(query.safeParse({ inlineImages: 'url' }).success).toBe(true);
      expect(query.safeParse({ inlineImages: 'data' }).success).toBe(false);
      expect(query.safeParse({ inlineImages: '1' }).success).toBe(false);
    }
  });
});

describe('mail.getAttachment', () => {
  it('takes inline=1 and nothing else for the preview', () => {
    expect(AttachmentQuery.safeParse({}).success).toBe(true);
    expect(AttachmentQuery.safeParse({ inline: '1' }).success).toBe(true);
    expect(AttachmentQuery.safeParse({ inline: 'true' }).success).toBe(false);
    expect(AttachmentQuery.safeParse({ inline: '0' }).success).toBe(false);
  });
});

describe('mail.getAttachmentScan', () => {
  const one = { part: '2', verdict: 'warn', reasons: ['pdfScript'], scanned: true };

  it('says whether the bytes were read', () => {
    const { scanned: _, ...withoutScanned } = one;
    expect(AttachmentScanResponse.safeParse({ attachments: [withoutScanned] }).success).toBe(false);
  });

  it('takes only the known reasons and verdicts', () => {
    expect(AttachmentScanResponse.safeParse({ attachments: [one] }).success).toBe(true);
    expect(AttachmentScanResponse.safeParse({ attachments: [{ ...one, reasons: ['virus'] }] }).success).toBe(
      false,
    );
    expect(AttachmentScanResponse.safeParse({ attachments: [{ ...one, verdict: 'block' }] }).success).toBe(
      false,
    );
  });
});

describe('mail.renderBody', () => {
  it('takes a dark or light theme and the remote images flag, nothing else', () => {
    expect(RenderBodyQuery.safeParse({}).success).toBe(true);
    expect(RenderBodyQuery.safeParse({ theme: 'light', remoteImages: '1' }).success).toBe(true);
    expect(RenderBodyQuery.safeParse({ theme: 'sepia' }).success).toBe(false);
    expect(RenderBodyQuery.safeParse({ remoteImages: 'true' }).success).toBe(false);
  });

  it('keeps the page inert: no scripts, no forms, no <base>, framed only by the app', () => {
    const directives = RENDER_BODY_CSP.split(';').map((d) => d.trim());
    expect(directives[0]).toBe('sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox');
    expect(RENDER_BODY_CSP).not.toMatch(/allow-scripts|allow-forms/);
    expect(directives).toContain("script-src 'none'");
    expect(directives).toContain("form-action 'none'");
    expect(directives).toContain("base-uri 'none'");
    expect(directives).toContain("frame-ancestors 'self'");
  });

  it('loads its font from a same-origin path', () => {
    expect(RENDER_BODY_FONT_PATH).toMatch(/^\/[\w/.-]+\.woff2$/);
  });
});
