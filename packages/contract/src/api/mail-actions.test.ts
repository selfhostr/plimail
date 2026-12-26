import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ErrorBody, type RouteContract } from '../route.ts';
import { mailActionsRoutes } from './mail-actions.ts';

// Widened, so every route reads as the common shape.
const routes: readonly RouteContract[] = mailActionsRoutes;

const specFile = 'specs/api/mail-actions.md';
const spec = readFileSync(new URL(`../../../../${specFile}`, import.meta.url), 'utf8');

// GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens.
const anchors = new Set(
  [...spec.matchAll(/^## (.+)$/gm)].map((m) =>
    (m[1] ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replace(/ /g, '-'),
  ),
);

const A = '6f1c2a34-9b7e-4d21-8c3f-0a1b2c3d4e5f';
const B = '0c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f';
const ACCOUNT = 'a1b2c3d4-e5f6-4789-8abc-def012345678';

// One realistic answer per route, shaped as the old backend sends it (see the spec's Source lines).
const ok: Record<string, { status: number; body: unknown }> = {
  'mail.setRead': { status: 200, body: { ok: true, is_read: true } },
  'mail.setStar': { status: 200, body: { ok: true, is_starred: false } },
  'mail.bulkRead': { status: 200, body: { ok: true, updated: [A] } },
  'mail.bulkStar': { status: 200, body: { ok: true, updated: [] } },
  'mail.markAllRead': { status: 200, body: { ok: true } },
  'mail.deleteMessage': { status: 200, body: { ok: true } },
  'mail.bulkDelete': {
    status: 200,
    body: {
      ok: true,
      deleted: [A],
      failed: [
        { id: B, reason: 'changed' },
        { id: ACCOUNT, reason: 'not_found' },
      ],
    },
  },
  'mail.bulkMove': { status: 200, body: { ok: true, moved: [A, B] } },
  'mail.bulkMoveToAccount': {
    status: 200,
    body: {
      ok: true,
      moved: [A],
      failed: [
        { id: B, reason: 'source_kept' },
        { id: ACCOUNT, reason: 'append_failed' },
      ],
    },
  },
  'mail.bulkArchive': { status: 200, body: { ok: true, archived: [A], noArchiveFolder: [ACCOUNT] } },
  'mail.archiveThreads': {
    status: 200,
    body: {
      ok: true,
      threads: [{ threadId: '<root@x>', folder: 'INBOX', accountId: ACCOUNT, ids: [A, B], moved: [A, B] }],
      noArchiveFolder: [],
    },
  },
  'mail.trashThreads': {
    status: 200,
    body: {
      ok: true,
      threads: [{ threadId: '<root@x>', folder: 'INBOX', accountId: null, ids: [A], moved: [] }],
    },
  },
  'mail.moveThreads': {
    status: 200,
    body: {
      ok: true,
      threads: [{ threadId: '<root@x>', folder: 'INBOX', accountId: ACCOUNT, ids: [A, B], moved: [A, B] }],
    },
  },
  'mail.copyMessage': { status: 200, body: { ok: true, uid: null } },
  'mail.markSpam': { status: 200, body: { ok: true, folder: 'Junk', newUid: 4812 } },
  'mail.markHam': { status: 200, body: { ok: true, alreadyInFolder: true, folder: 'INBOX' } },
  'mail.snooze': { status: 200, body: { ok: true } },
  'mail.changeSnooze': { status: 200, body: { ok: true, until: '2026-12-03T07:00:00.000Z' } },
  'mail.unsnooze': { status: 200, body: { ok: true, restored: 2 } },
  'mail.createFolder': { status: 200, body: { ok: true, path: 'INBOX.Projects.2026' } },
  'mail.deleteFolder': { status: 200, body: { ok: true } },
  'mail.renameFolder': { status: 200, body: { ok: true, newPath: 'INBOX.Clients' } },
  'mail.moveFolder': { status: 200, body: { ok: true, newPath: 'INBOX.Archive.Clients' } },
  'mail.emptyFolder': { status: 202, body: { ok: true, started: true } },
  'mail.setCategory': { status: 200, body: { ok: true, category: 'newsletter' } },
  'mail.pinMessage': { status: 200, body: { ok: true, pinned: true } },
  'mail.muteThread': { status: 200, body: { ok: true, muted: true } },
  'mail.unsubscribe': {
    status: 200,
    body: { ok: true, type: 'url', url: 'https://lists.example.org/unsub?u=42', mailto: null },
  },
  'mail.unsubscribeDone': { status: 200, body: { ok: true } },
  'mail.syncNow': { status: 200, body: { ok: true } },
  'mail.syncFolders': { status: 200, body: { ok: true } },
  'mail.syncFolder': { status: 200, body: { ok: true } },
};

describe('mailActionsRoutes', () => {
  it('has unique ids and unique method + path pairs', () => {
    const ids = routes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = routes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(routes.map((r) => [r.id, r] as const))('%s points to an anchor of its spec', (_, r) => {
    const [file, anchor] = r.spec.split('#');
    expect(file).toBe(specFile);
    expect(anchors.has(anchor ?? '')).toBe(true);
  });

  it.each(routes.map((r) => [r.id, r] as const))('%s accepts a realistic answer', (id, r) => {
    const example = ok[id];
    expect(example).toBeDefined();
    if (!example) return;
    const schema = r.responses[example.status];
    expect(schema).toBeDefined();
    expect(schema?.safeParse(example.body).success).toBe(true);
    expect(r.responses[401]).toBe(ErrorBody);
  });

  it('has no example left for a route that does not exist', () => {
    expect(Object.keys(ok).sort()).toEqual(routes.map((r) => r.id).sort());
  });
});

describe('mail action bodies', () => {
  const route = (id: string) => {
    const r = routes.find((x) => x.id === id);
    if (!r) throw new Error(id);
    return r;
  };

  it('bounds bulk ids to 1..500 loose UUIDs', () => {
    const body = route('mail.bulkMove').body;
    expect(body?.safeParse({ ids: [A], folder: 'Archive' }).success).toBe(true);
    expect(body?.safeParse({ ids: [], folder: 'Archive' }).success).toBe(false);
    expect(body?.safeParse({ ids: Array(501).fill(A), folder: 'Archive' }).success).toBe(false);
    expect(body?.safeParse({ ids: ['42'], folder: 'Archive' }).success).toBe(false);
    // Any version nibble, as the old backend accepts.
    expect(body?.safeParse({ ids: ['00000000-0000-0000-0000-000000000000'], folder: 'X' }).success).toBe(
      true,
    );
  });

  it('refuses folder names with control characters or over 255 characters', () => {
    const body = route('mail.copyMessage').body;
    expect(body?.safeParse({ folder: 'Projects/2026' }).success).toBe(true);
    expect(body?.safeParse({ folder: 'bad\nname' }).success).toBe(false);
    expect(body?.safeParse({ folder: 'x'.repeat(256) }).success).toBe(false);
    expect(body?.safeParse({ folder: '' }).success).toBe(false);
  });

  it('keeps bulk-delete failure reasons to the four the front knows', () => {
    const schema = route('mail.bulkDelete').responses[200];
    expect(schema?.safeParse({ ok: true, deleted: [], failed: [{ id: A, reason: 'quota' }] }).success).toBe(
      false,
    );
  });

  it('bounds a move to another account to 50 ids and needs the destination account and folder', () => {
    const body = route('mail.bulkMoveToAccount').body;
    expect(body?.safeParse({ ids: [A], accountId: ACCOUNT, folder: 'Archive' }).success).toBe(true);
    expect(body?.safeParse({ ids: Array(51).fill(A), accountId: ACCOUNT, folder: 'Archive' }).success).toBe(
      false,
    );
    expect(body?.safeParse({ ids: [A], folder: 'Archive' }).success).toBe(false);
    expect(body?.safeParse({ ids: [A], accountId: 'nope', folder: 'Archive' }).success).toBe(false);
    expect(body?.safeParse({ ids: [A], accountId: ACCOUNT, folder: '' }).success).toBe(false);
  });

  it('names a conversation by its thread key and folder, 1..100 of them, the account optional', () => {
    for (const id of ['mail.archiveThreads', 'mail.trashThreads', 'mail.moveThreads']) {
      const parse = (threads: unknown) =>
        route(id).body?.safeParse({ threads, ...(id === 'mail.moveThreads' ? { folder: 'Archive' } : {}) });
      const one = { threadId: '<root@x>', folder: 'INBOX' };
      expect(parse([one])?.success).toBe(true);
      expect(parse([{ ...one, accountId: ACCOUNT }])?.success).toBe(true);
      expect(parse([])?.success).toBe(false);
      expect(parse(Array(101).fill(one))?.success).toBe(false);
      expect(parse([{ ...one, threadId: '' }])?.success).toBe(false);
      expect(parse([{ threadId: '<root@x>' }])?.success).toBe(false);
      expect(parse([{ ...one, accountId: 'nope' }])?.success).toBe(false);
    }
  });

  it('answers the sync triggers with an empty body', () => {
    expect(route('mail.syncNow').body?.safeParse({}).success).toBe(true);
  });
});
