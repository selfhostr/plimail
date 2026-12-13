import type { MailEngine, MessageRef } from '@plimail/contract';
import { createLogger } from '@plimail/core';
import { ImapMailEngine } from '@plimail/imap';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeMailEngine } from '../fakeEngine.ts';
import {
  FORWARDED_EXTRAS,
  type ForwardedExtra,
  type ProtocolDirectory,
  ProtocolEngine,
  protocolRefusal,
  UnsupportedProtocolError,
} from './protocolEngine.ts';

const IMAP = 'aaaaaaaa-0000-4000-8000-000000000001';
const JMAP = 'aaaaaaaa-0000-4000-8000-000000000002';
const ODD = 'aaaaaaaa-0000-4000-8000-000000000003';
const log = createLogger({ logLevel: 'silent' });

let imap: FakeMailEngine;
let recorded: Array<[string, string]>;
let engine: ProtocolEngine;

const directory = (): ProtocolDirectory => ({
  async nonImapAccounts() {
    return [
      { id: JMAP, protocol: 'jmap' },
      { id: ODD, protocol: 'pop3' },
    ];
  },
  async recordUnsupported(accountId, message) {
    recorded.push([accountId, message]);
  },
});

const ref = (accountId: string, uid = 1): MessageRef => ({
  accountId,
  folder: 'INBOX',
  uid,
  uidValidity: 1,
  messageId: '<m@x.test>',
});

beforeEach(async () => {
  imap = new FakeMailEngine();
  recorded = [];
  engine = new ProtocolEngine(imap, directory(), log);
  await engine.load();
});

describe('ProtocolEngine, IMAP accounts', () => {
  it('hands every call to the IMAP engine, with the same answers', async () => {
    await engine.start(IMAP);
    const uid = imap.seed(IMAP, 'INBOX', { messageId: '<m@x.test>', body: { text: 'hello' } });
    expect((await engine.fetchBody(ref(IMAP, uid))).text).toBe('hello');
    await engine.setFlags([ref(IMAP, uid)], ['\\Seen'], 'add');
    expect(engine.health(IMAP)).toEqual(imap.health(IMAP));
    expect(engine.reindexRunning(IMAP)).toBe(false);
    expect(imap.calls.map((c) => c.method)).toEqual(['start', 'fetchBody', 'setFlags']);
    expect(engine.protocolOf(IMAP)).toBe('imap');
  });

  it('offers exactly the capabilities beyond MailEngine that the IMAP engine has', () => {
    const inner = imap as unknown as Record<string, unknown>;
    const outer = engine as unknown as Record<string, unknown>;
    for (const name of FORWARDED_EXTRAS) expect(typeof outer[name], name).toBe(typeof inner[name]);
    const bare = new ProtocolEngine({} as MailEngine, directory(), log) as unknown as Record<string, unknown>;
    for (const name of FORWARDED_EXTRAS) expect(bare[name], name).toBeUndefined();
  });

  it('forwards an extra to the IMAP engine for an IMAP account', async () => {
    await engine.start(IMAP);
    const outer = engine as unknown as { createFolder(id: string, path: string): Promise<string> };
    expect(await outer.createFolder(IMAP, 'Projects')).toBe('Projects');
    expect(imap.calls.at(-1)?.method).toBe('createFolder');
  });
});

describe('ProtocolEngine, accounts of another protocol (JMAP before its engine)', () => {
  it('reports the account failed, with the reason as the health problem', () => {
    const h = engine.health(JMAP);
    expect(h).toMatchObject({ connected: false, state: 'failed', mode: null });
    expect(h.problem).toBe('JMAP accounts are not supported yet: this account does not sync');
    expect(engine.health(ODD).problem).toMatch(/"pop3" are not supported/);
    expect(engine.reindexRunning(JMAP)).toBe(false);
  });

  it('start resolves without running it as IMAP and records why on the account', async () => {
    await engine.start(JMAP);
    await engine.stop(JMAP);
    expect(imap.calls).toEqual([]);
    expect(recorded).toEqual([[JMAP, 'JMAP accounts are not supported yet: this account does not sync']]);
  });

  it('a failure to record the reason does not fail start', async () => {
    const failing = new ProtocolEngine(
      imap,
      {
        ...directory(),
        recordUnsupported: async () => {
          throw new Error('db down');
        },
      },
      log,
    );
    await failing.load();
    await expect(failing.start(JMAP)).resolves.toBeUndefined();
  });

  it('reconnect and every action on its mail throw UnsupportedProtocolError, and never reach the IMAP engine', async () => {
    const r = ref(JMAP);
    const calls: Array<() => Promise<unknown>> = [
      () => engine.reconnect(JMAP),
      () => engine.reindex(JMAP),
      () => engine.syncFolders(JMAP),
      () => engine.syncFolder(JMAP, 'INBOX'),
      () => engine.fetchBody(r),
      () => engine.fetchParts(r, ['1']),
      () => engine.fetchRaw(r),
      () => engine.fetchHeaders(r),
      () => engine.findUidByMessageId(JMAP, 'INBOX', '<m@x.test>'),
      () => engine.findDrafts(JMAP, 'Drafts', {}),
      () => engine.setFlags([ref(IMAP), r], ['\\Seen'], 'add'),
      () => engine.move([r], 'Archive'),
      () => engine.remove([r]),
      () => engine.removeDraft(JMAP, 'Drafts', 1),
      () => engine.emptyFolder(JMAP, 'Trash'),
      () => engine.append(JMAP, 'INBOX', new Uint8Array(), []),
      () => engine.markAllRead(JMAP, 'INBOX'),
      () => engine.applyInboxRules(JMAP, []),
      () => engine.recategorize(JMAP),
      () => (engine as unknown as { copy(refs: MessageRef[], t: string): Promise<unknown> }).copy([r], 'X'),
      () =>
        (engine as unknown as { createFolder(id: string, p: string): Promise<unknown> }).createFolder(
          JMAP,
          'X',
        ),
      () =>
        (
          engine as unknown as { readPartWindow(ref: MessageRef, p: string, w: object): Promise<unknown> }
        ).readPartWindow(r, '1', { start: 0, length: 1 }),
    ];
    for (const call of calls) await expect(call()).rejects.toBeInstanceOf(UnsupportedProtocolError);
    expect(imap.calls).toEqual([]);
  });
});

describe('protocolRefusal', () => {
  it('lets IMAP and JMAP through and refuses anything else', () => {
    expect(protocolRefusal('imap')).toBeNull();
    expect(protocolRefusal('jmap')).toBeNull();
    expect(protocolRefusal('IMAP')).toMatch(/Unknown protocol/);
  });
});

describe('ProtocolEngine with a JMAP engine', () => {
  let jmap: FakeMailEngine;
  let routed: ProtocolEngine;
  const NEW = 'aaaaaaaa-0000-4000-8000-000000000009';
  beforeEach(async () => {
    jmap = new FakeMailEngine();
    routed = new ProtocolEngine(imap, directory(), log, { jmap });
    await routed.load();
  });

  it('hands a JMAP account to the JMAP engine, never to the IMAP one', async () => {
    await routed.start(JMAP);
    const uid = jmap.seed(JMAP, 'INBOX', { messageId: '<m@x.test>', body: { text: 'from jmap' } });
    expect((await routed.fetchBody(ref(JMAP, uid))).text).toBe('from jmap');
    await routed.syncFolder(JMAP, 'INBOX');
    expect(routed.health(JMAP)).toEqual(jmap.health(JMAP));
    const outer = routed as unknown as { createFolder(id: string, path: string): Promise<string> };
    await outer.createFolder(JMAP, 'Projects');
    expect(jmap.calls.map((c) => c.method)).toEqual(['start', 'fetchBody', 'syncFolder', 'createFolder']);
    expect(imap.calls).toEqual([]);
  });

  it('still refuses an account of an unknown protocol', async () => {
    await expect(routed.fetchRaw(ref(ODD))).rejects.toBeInstanceOf(UnsupportedProtocolError);
    expect(routed.health(ODD).state).toBe('failed');
    expect(jmap.calls).toEqual([]);
  });

  it('routes a JMAP account created after boot once registered', async () => {
    await routed.start(NEW);
    expect(imap.calls.map((c) => c.method)).toEqual(['start']);
    routed.register(NEW, 'jmap');
    await routed.start(NEW);
    expect(jmap.calls.map((c) => c.method)).toEqual(['start']);
  });

  it('refuses a batch that mixes a JMAP account with another before calling any engine', async () => {
    await expect(routed.setFlags([ref(IMAP), ref(JMAP)], ['\\Seen'], 'add')).rejects.toThrow(/read-only/);
    await expect(routed.move([ref(JMAP), ref(IMAP)], 'Trash')).rejects.toThrow(/read-only/);
    expect(imap.calls).toEqual([]);
    expect(jmap.calls).toEqual([]);
  });

  it('delivers the events of both engines', () => {
    const got: string[] = [];
    const off = routed.on('sync_complete', (e) => got.push(e.accountId));
    (imap as unknown as { emit(e: unknown): void }).emit({ type: 'sync_complete', accountId: IMAP });
    (jmap as unknown as { emit(e: unknown): void }).emit({ type: 'sync_complete', accountId: JMAP });
    off();
    (jmap as unknown as { emit(e: unknown): void }).emit({ type: 'sync_complete', accountId: JMAP });
    expect(got).toEqual([IMAP, JMAP]);
  });
});

// The IMAP engine's capabilities beyond MailEngine reach the routes only through this class: one it gains
// later and nobody forwards would quietly disappear (the routes fall back or answer "unsupported"). Checked
// by the type checker on every public member of ImapMailEngine (`keyof` leaves the private ones out).
const CONTRACT = [
  'start',
  'stop',
  'reconnect',
  'reindex',
  'syncFolders',
  'syncFolder',
  'fetchBody',
  'fetchParts',
  'fetchRaw',
  'fetchHeaders',
  'findUidByMessageId',
  'findDrafts',
  'setFlags',
  'move',
  'guardMove',
  'remove',
  'removeDraft',
  'emptyFolder',
  'append',
  'markAllRead',
  'reindexRunning',
  'applyInboxRules',
  'health',
  'setCategory',
  'recategorize',
  'invalidateCategories',
  'on',
] as const satisfies ReadonlyArray<keyof MailEngine>;
/** Called by main.ts on the IMAP engine itself (shutdown), or by the engine on itself only. */
type NotForwarded = 'shutdown' | 'copyReport' | 'setFlagsReport';
type Unrouted = Exclude<keyof ImapMailEngine, (typeof CONTRACT)[number] | ForwardedExtra | NotForwarded>;
// A type error here names a public member of ImapMailEngine that ProtocolEngine neither forwards nor lists.
const everyMemberRouted: [Unrouted] extends [never] ? true : Unrouted = true;

describe('in step with the IMAP engine', () => {
  it('routes every MailEngine method and every forwarded extra', () => {
    expect(everyMemberRouted).toBe(true);
    for (const name of CONTRACT) {
      expect(typeof (engine as unknown as Record<string, unknown>)[name], name).toBe('function');
    }
    for (const name of FORWARDED_EXTRAS) expect(typeof ImapMailEngine.prototype[name], name).toBe('function');
  });
});
