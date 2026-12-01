import type { EngineEvent, MessageRef } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { bridgeEngineToBus } from './engineBridge.ts';
import { FakeMailEngine, MessageMismatchError, NotFoundError } from './fakeEngine.ts';

function setup() {
  const engine = new FakeMailEngine();
  const uid = engine.seed('acc', 'INBOX', { messageId: '<a@x>', body: { text: 'hello' } });
  const ref: MessageRef = { accountId: 'acc', folder: 'INBOX', uid, messageId: '<a@x>' };
  return { engine, ref };
}

describe('FakeMailEngine', () => {
  it('moves a message when the Message-ID matches and gives its new UID', async () => {
    const { engine, ref } = setup();
    const res = await engine.move([ref], 'Archive');
    expect(res.moved).toEqual([{ from: ref, newUid: 1 }]);
    expect(engine.messages('acc', 'INBOX')).toEqual([]);
    expect((await engine.fetchBody({ ...ref, folder: 'Archive', uid: 1 })).text).toBe('hello');
  });

  it('refuses move and remove when another message sits at the UID, and touches nothing', async () => {
    const { engine, ref } = setup();
    const other = engine.seed('acc', 'INBOX', { messageId: '<b@x>' });
    const wrong = { ...ref, messageId: '<stale@x>' };
    await expect(engine.move([{ ...ref, uid: other, messageId: '<b@x>' }, wrong], 'Archive')).rejects.toThrow(
      MessageMismatchError,
    );
    await expect(engine.remove([wrong])).rejects.toThrow(MessageMismatchError);
    expect(engine.messages('acc', 'INBOX')).toHaveLength(2);
  });

  it('sets and clears flags, appends with a fresh UID', async () => {
    const { engine, ref } = setup();
    await engine.setFlags([ref], ['\\Seen'], 'add');
    expect(engine.messages('acc', 'INBOX')[0]?.flags.has('\\Seen')).toBe(true);
    await engine.setFlags([ref], ['\\Seen'], 'remove');
    expect(engine.messages('acc', 'INBOX')[0]?.flags.size).toBe(0);
    expect(await engine.append('acc', 'Sent', new Uint8Array([1]), ['\\Seen'])).toBe(1);
    await expect(engine.fetchBody({ ...ref, uid: 99 })).rejects.toThrow(NotFoundError);
  });

  it('is idempotent on start and reports errors through health and events', async () => {
    const engine = new FakeMailEngine();
    const seen: EngineEvent[] = [];
    engine.on('account_error', (e) => seen.push(e));
    await engine.start('acc');
    await engine.start('acc');
    expect(engine.health('acc')).toMatchObject({ connected: true, lastError: null });
    engine.fail('acc', 'Authentication failed');
    expect(engine.health('acc')).toMatchObject({ connected: false, lastError: 'Authentication failed' });
    expect(seen).toEqual([{ type: 'account_error', accountId: 'acc', error: 'Authentication failed' }]);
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
    engine.emit({ type: 'folders_synced', accountId: 'unknown' });
    off();
    engine.emit({ type: 'folders_synced', accountId: 'acc' });
    expect(published).toEqual([['u1', { type: 'folders_synced', accountId: 'acc' }]]);
    expect(orphans).toHaveLength(1);
  });
});
