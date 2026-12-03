import type { EngineEvent, EngineEventOf, MailEngine } from '@plimail/contract';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { bridgeEngineToBus } from './engineBridge.ts';
import { FakeMailEngine, MessageMismatchError, NotFoundError } from './fakeEngine.ts';

function setup() {
  const engine = new FakeMailEngine();
  const uid = engine.seed('acc', 'INBOX', { messageId: '<a@x>', body: { text: 'hello' } });
  return { engine, ref: engine.ref('acc', 'INBOX', uid) };
}

describe('FakeMailEngine', () => {
  it('moves a message when the Message-ID matches and gives its new UID', async () => {
    const { engine, ref } = setup();
    const res = await engine.move([ref], 'Archive');
    expect(res).toEqual({ moved: [{ from: ref, newUid: 1 }], failed: [] });
    expect(engine.messages('acc', 'INBOX')).toEqual([]);
    expect((await engine.fetchBody(engine.ref('acc', 'Archive', 1))).text).toBe('hello');
  });

  it('reports a ref whose Message-ID differs, moves the others, and never touches it', async () => {
    const { engine, ref } = setup();
    const other = engine.ref('acc', 'INBOX', engine.seed('acc', 'INBOX', { messageId: '<b@x>' }));
    const wrong = { ...ref, messageId: '<stale@x>' };
    expect(await engine.move([other, wrong], 'Archive')).toEqual({
      moved: [{ from: other, newUid: 1 }],
      failed: [{ ref: wrong, reason: 'mismatch' }],
    });
    expect(await engine.remove([wrong])).toEqual([{ ref: wrong, outcome: 'mismatch' }]);
    expect(engine.messages('acc', 'INBOX')).toHaveLength(1);
    await expect(engine.fetchRaw(wrong)).rejects.toThrow(MessageMismatchError);
  });

  it('refuses every ref of a folder whose UIDVALIDITY changed', async () => {
    const { engine, ref } = setup();
    engine.renumber('acc', 'INBOX');
    expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'uidvalidity_changed' }]);
    expect((await engine.move([ref], 'Archive')).failed).toEqual([{ ref, reason: 'uidvalidity_changed' }]);
    expect(engine.messages('acc', 'INBOX')).toHaveLength(1);
  });

  it('tells removed from gone', async () => {
    const { engine, ref } = setup();
    expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'removed' }]);
    expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'gone' }]);
  });

  it('removes a draft without a row only when it carries \\Draft', async () => {
    const engine = new FakeMailEngine();
    const draft = engine.seed('acc', 'Drafts', { messageId: '<d@x>', flags: ['\\Draft'] });
    const mail = engine.seed('acc', 'Drafts', { messageId: '<m@x>' });
    expect(await engine.removeDraft('acc', 'Drafts', mail)).toBe('not_a_draft');
    expect(await engine.removeDraft('acc', 'Drafts', draft)).toBe('removed');
    expect(await engine.removeDraft('acc', 'Drafts', draft)).toBe('gone');
    expect(engine.messages('acc', 'Drafts').map((m) => m.uid)).toEqual([mail]);
  });

  it('reads parts and the raw message, and finds messages by header', async () => {
    const engine = new FakeMailEngine();
    const ics = {
      partId: '2',
      contentType: 'text/calendar',
      filename: 'invite.ics',
      data: new Uint8Array([66]),
    };
    const uid = engine.seed('acc', 'INBOX', {
      messageId: '<a@x>',
      raw: new Uint8Array([1, 2]),
      parts: { '2': { content: ics.data, contentType: ics.contentType, filename: ics.filename } },
    });
    const ref = engine.ref('acc', 'INBOX', uid);
    expect(await engine.fetchParts(ref, ['2', '9'])).toEqual([ics]);
    expect(await engine.fetchRaw(ref)).toEqual(new Uint8Array([1, 2]));
    expect(await engine.findUidByMessageId('acc', 'INBOX', '<a@x>')).toBe(uid);
    expect(await engine.findUidByMessageId('acc', 'INBOX', '<none@x>')).toBeNull();
    const d = engine.seed('acc', 'Drafts', { messageId: '<d@x>', inReplyTo: '<a@x>' });
    engine.seed('acc', 'Drafts', { messageId: '<e@x>', references: ['<z@x>'] });
    expect(await engine.findDrafts('acc', 'Drafts', { inReplyTo: ['<a@x>'], references: ['<a@x>'] })).toEqual(
      [engine.ref('acc', 'Drafts', d)],
    );
  });

  it('sets and clears flags, appends with a fresh UID, empties a folder', async () => {
    const { engine, ref } = setup();
    await engine.setFlags([ref], ['\\Seen'], 'add');
    expect(engine.messages('acc', 'INBOX')[0]?.flags.has('\\Seen')).toBe(true);
    await engine.setFlags([ref], ['\\Seen'], 'remove');
    expect(engine.messages('acc', 'INBOX')[0]?.flags.size).toBe(0);
    expect(await engine.append('acc', 'Sent', new Uint8Array([1]), ['\\Seen'])).toBe(1);
    await expect(engine.fetchBody({ ...ref, uid: 99 })).rejects.toThrow(NotFoundError);
    expect(await engine.emptyFolder('acc', 'INBOX')).toBe(1);
    expect(engine.messages('acc', 'INBOX')).toEqual([]);
  });

  it('is idempotent on start and reports errors through health and events', async () => {
    const engine = new FakeMailEngine();
    const seen: EngineEvent[] = [];
    engine.on('account_error', (e) => seen.push(e));
    await engine.start('acc');
    await engine.start('acc');
    expect(engine.health('acc')).toMatchObject({ connected: true, mode: 'idle', lastError: null });
    await engine.syncFolders('acc');
    engine.fail('acc', 'Authentication failed');
    expect(engine.health('acc')).toMatchObject({
      connected: false,
      mode: null,
      lastError: 'Authentication failed',
    });
    expect(seen).toEqual([
      { type: 'account_error', accountId: 'acc', error: 'Authentication failed', code: 'connection' },
    ]);
  });

  it('hands a listener only the events of its type', () => {
    const engine = new FakeMailEngine();
    const seen: string[] = [];
    engine.on('backfill_progress', (e) => seen.push(`${e.synced}/${e.total}`));
    engine.emit({ type: 'backfill_complete', accountId: 'acc' });
    engine.emit({ type: 'backfill_progress', accountId: 'acc', synced: 1, total: 2 });
    expect(seen).toEqual(['1/2']);
  });
});

describe('FakeMailEngine accounts', () => {
  it('reconnect forgets the error and the backoff, and says connected', async () => {
    const engine = new FakeMailEngine();
    const seen: EngineEvent[] = [];
    engine.on('account_connected', (e) => seen.push(e));
    await engine.start('acc');
    engine.fail('acc', 'Connection refused', new Date('2026-12-01T10:00:00Z'));
    expect(engine.health('acc')).toMatchObject({
      connected: false,
      cooldownUntil: '2026-12-01T10:00:00.000Z',
    });
    await engine.reconnect('acc');
    expect(engine.health('acc')).toMatchObject({ connected: true, lastError: null, cooldownUntil: null });
    expect(seen).toEqual([{ type: 'account_connected', accountId: 'acc' }]);
  });

  it('reindex reports its progress with the backfill events', async () => {
    const engine = new FakeMailEngine();
    engine.seed('acc', 'INBOX', { messageId: '<a@x>' });
    engine.seed('acc', 'Sent', { messageId: '<b@x>' });
    const seen: string[] = [];
    for (const t of [
      'backfill_all_start',
      'backfill_progress',
      'backfill_complete',
      'backfill_all_complete',
    ] as const)
      engine.on(t, (e) => seen.push('synced' in e ? `${e.type} ${e.synced}/${e.total}` : e.type));
    await engine.reindex('acc');
    expect(seen).toEqual([
      'backfill_all_start',
      'backfill_progress 1/2',
      'backfill_progress 2/2',
      'backfill_complete',
      'backfill_all_complete',
    ]);
  });

  it('keeps the Content-ID of attachments and brackets a Message-ID once', async () => {
    const engine = new FakeMailEngine();
    const att = { partId: '2', filename: 'logo.png', contentType: 'image/png', size: 3, contentId: 'logo@x' };
    const a = engine.seed('acc', 'INBOX', { messageId: '<a@x>', body: { attachments: [att] } });
    const b = engine.seed('acc', 'INBOX', { messageId: 'b@x' });
    expect((await engine.fetchBody(engine.ref('acc', 'INBOX', a))).attachments).toEqual([att]);
    expect(engine.messages('acc', 'INBOX').map((m) => Buffer.from(m.headers).toString())).toEqual([
      'Message-ID: <a@x>',
      'Message-ID: <b@x>',
    ]);
    expect(b).toBe(2);
  });
});

describe('FakeMailEngine events, as packages/imap after #122', () => {
  const record = (engine: FakeMailEngine) => {
    const seen: string[] = [];
    for (const t of [
      'folders_synced',
      'flags_synced',
      'new_messages',
      'backfill_all_start',
      'backfill_progress',
      'backfill_complete',
      'backfill_all_complete',
      'sync_complete',
    ] as const)
      engine.on(t, (e) =>
        seen.push(
          e.type === 'new_messages'
            ? `new_messages ${e.count} ${e.messages.map((m) => m.id).join(',')}`
            : e.type === 'backfill_progress'
              ? `${e.type} ${e.synced}/${e.total}`
              : e.type,
        ),
      );
    return seen;
  };

  it('a first start lists the folders, announces the unread INBOX mail, then fills the other folders', async () => {
    const engine = new FakeMailEngine();
    engine.seed('acc', 'INBOX', { messageId: '<a@x>', flags: ['\\Seen'] });
    const unread = engine.seed('acc', 'INBOX', { messageId: '<b@x>' });
    engine.seed('acc', 'Archive', { messageId: '<c@x>' });
    engine.addFolder('acc', 'Empty');
    const seen = record(engine);
    await engine.start('acc');
    expect(seen).toEqual([
      'folders_synced',
      `new_messages 1 acc:INBOX:${unread}`,
      'backfill_all_start',
      'backfill_progress 0/1',
      'backfill_complete',
      'backfill_all_complete',
    ]);
    seen.length = 0;
    await engine.stop('acc');
    await engine.start('acc');
    await engine.reconnect('acc');
    expect(seen).toEqual([]);
  });

  it('a first start of an empty account still walks its folders, and announces nothing', async () => {
    const engine = new FakeMailEngine();
    const seen = record(engine);
    await engine.reconnect('acc');
    expect(seen).toEqual(['folders_synced', 'backfill_all_start', 'backfill_all_complete']);
  });

  it('sends folders_synced only when the folder list changed', async () => {
    const engine = new FakeMailEngine();
    await engine.start('acc');
    const seen = record(engine);
    await engine.syncFolders('acc');
    expect(seen).toEqual([]);
    await engine.createFolder('acc', 'Projects');
    await engine.syncFolders('acc');
    await engine.syncFolders('acc');
    expect(seen).toEqual(['folders_synced']);
  });

  it('ends each on-demand folder sync with one sync_complete, even when nothing changed', async () => {
    const engine = new FakeMailEngine();
    engine.addFolder('acc', 'INBOX');
    const seen = record(engine);
    await engine.syncFolder('acc', 'INBOX');
    await engine.syncFolder('acc', 'INBOX');
    expect(seen).toEqual(['sync_complete', 'sync_complete']);
    await expect(engine.syncFolder('acc', 'Nope')).rejects.toThrow(NotFoundError);
    expect(seen).toHaveLength(2);
  });

  it('sends flags_synced only when another client changed read or starred', () => {
    const engine = new FakeMailEngine();
    const uid = engine.seed('acc', 'INBOX', { messageId: '<a@x>' });
    const seen = record(engine);
    engine.changeFlagsOnServer('acc', 'INBOX', uid, { add: ['\\Recent', '$Label1'] });
    expect(seen).toEqual([]);
    engine.changeFlagsOnServer('acc', 'INBOX', uid, { add: ['\\Seen'] });
    engine.changeFlagsOnServer('acc', 'INBOX', uid, { add: ['\\Flagged'], remove: ['$Label1'] });
    engine.changeFlagsOnServer('acc', 'INBOX', uid, { add: ['\\Seen'] });
    expect(seen).toEqual(['flags_synced', 'flags_synced']);
  });

  it('copy refuses a stale ref and says gone for a vanished one, by name and code', async () => {
    const engine = new FakeMailEngine();
    engine.addFolder('acc', 'Projects');
    const ref = engine.ref('acc', 'INBOX', engine.seed('acc', 'INBOX', { messageId: '<a@x>' }));
    await expect(engine.copy([{ ...ref, messageId: '<other@x>' }], 'Projects')).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'mismatch',
    });
    engine.renumber('acc', 'INBOX');
    await expect(engine.copy([ref], 'Projects')).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
    await expect(
      engine.copy([{ ...ref, uid: 99, uidValidity: undefined }], 'Projects'),
    ).rejects.toMatchObject({
      name: 'NotFoundError',
      code: 'gone',
    });
    expect(engine.messages('acc', 'Projects')).toEqual([]);
  });
});

describe('MailEngine.on typing', () => {
  it('narrows the event to the type listened to', () => {
    const engine: MailEngine = new FakeMailEngine();
    engine.on('new_messages', (e) => {
      expectTypeOf(e).toEqualTypeOf<EngineEventOf<'new_messages'>>();
      expectTypeOf(e.alertCount).toBeNumber();
    });
    engine.on('account_error', (e) => {
      expectTypeOf(e.code).toEqualTypeOf<
        | 'ms_imap_disabled_personal'
        | 'ms_imap_disabled_work'
        | 'oauth_reauth'
        | 'oauth_app_config'
        | 'auth_failed'
        | 'connection'
      >();
    });
    engine.on('sync_complete', (e) => {
      expectTypeOf(e.accountId).toBeString();
    });
    // @ts-expect-error the API emits folder_updated itself, the engine never does
    engine.on('folder_updated', () => {});
    // @ts-expect-error a folders_synced listener has no folder
    engine.on('folders_synced', (e) => e.folder);
  });
});

describe('bridgeEngineToBus', () => {
  it('publishes each event for the owner of its account, never for someone else', async () => {
    const engine = new FakeMailEngine();
    const published: Array<[string, EngineEvent]> = [];
    const orphans: EngineEvent[] = [];
    const off = bridgeEngineToBus(
      engine,
      (u, e) => published.push([u, e]),
      (acc) => (acc === 'acc' ? 'u1' : undefined),
      (e) => orphans.push(e),
    );
    engine.emit({ type: 'folders_synced', accountId: 'acc' });
    engine.emit({ type: 'drafts_changed', accountId: 'acc' });
    engine.emit({ type: 'folders_synced', accountId: 'unknown' });
    off();
    engine.emit({ type: 'folders_synced', accountId: 'acc' });
    expect(published).toEqual([
      ['u1', { type: 'folders_synced', accountId: 'acc' }],
      ['u1', { type: 'drafts_changed', accountId: 'acc' }],
    ]);
    expect(orphans).toHaveLength(1);
  });
});

describe('markAllRead', () => {
  it('marks up to the ceiling, inside the caller bracket, and refuses a renumbered folder', async () => {
    const engine = new FakeMailEngine();
    const a = engine.seed('acc', 'INBOX', { messageId: 'a@x' });
    const late = engine.seed('acc', 'INBOX', { messageId: 'late@x' });
    const uidValidity = engine.ref('acc', 'INBOX', a).uidValidity ?? 0;
    const bracket: string[] = [];
    const marker = { begin: () => bracket.push('begin'), end: () => bracket.push('end') };
    expect(await engine.markAllRead('acc', 'INBOX', { uidCeiling: a, uidValidity, marker })).toEqual({
      marked: 1,
      skipped: 0,
      uidCeiling: a,
    });
    expect(bracket).toEqual(['begin', 'end']);
    const seen = (uid: number) =>
      engine
        .messages('acc', 'INBOX')
        .find((m) => m.uid === uid)
        ?.flags.has('\\Seen');
    expect([seen(a), seen(late)]).toEqual([true, false]);
    engine.renumber('acc', 'INBOX');
    await expect(engine.markAllRead('acc', 'INBOX', { uidCeiling: late, uidValidity })).rejects.toMatchObject(
      {
        code: 'uidvalidity_changed',
      },
    );
    expect(seen(late)).toBe(false);
  });

  it('rejects a ceiling without its UIDVALIDITY, or the reverse, like the real engine', async () => {
    const engine = new FakeMailEngine();
    const a = engine.seed('acc', 'INBOX', { messageId: 'a@x' });
    const uidValidity = engine.ref('acc', 'INBOX', a).uidValidity ?? 0;
    // the type forbids it already; a caller that casts or reads JSON must still be stopped at run time
    await expect(engine.markAllRead('acc', 'INBOX', { uidCeiling: a } as never)).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(engine.markAllRead('acc', 'INBOX', { uidValidity } as never)).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(engine.messages('acc', 'INBOX')[0]?.flags.has('\\Seen')).toBe(false);
    // neither: the folder's own ceiling, as the real engine reads it from the cache
    expect((await engine.markAllRead('acc', 'INBOX')).marked).toBe(1);
  });
});
