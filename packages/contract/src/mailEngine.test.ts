import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ENGINE_EVENT_TYPES,
  type EngineEvent,
  type EngineEventOf,
  type MailEngine,
  type MessageRef,
} from './mailEngine.ts';
import { WsServerEvent } from './ws.ts';

describe('engine events', () => {
  it('are WebSocket events', () => {
    expectTypeOf<EngineEvent>().toExtend<WsServerEvent>();
    const wire = new Set(WsServerEvent.options.map((o) => o.shape.type.value));
    for (const t of ENGINE_EVENT_TYPES) expect(wire.has(t)).toBe(true);
    expect(new Set(ENGINE_EVENT_TYPES).size).toBe(ENGINE_EVENT_TYPES.length);
  });

  it('always name an account', () => {
    expectTypeOf<EngineEventOf<'sync_complete'>['accountId']>().toEqualTypeOf<string>();
    expectTypeOf<EngineEvent['accountId']>().toEqualTypeOf<string>();
  });

  it('every engine event passes the wire schema', () => {
    const e: EngineEvent = { type: 'account_error', accountId: 'a', error: 'x', code: 'auth_failed' };
    expect(WsServerEvent.parse(e)).toEqual(e);
  });
});

describe('MailEngine', () => {
  it('declares headers, copy and folder management with the signatures of packages/imap', () => {
    expectTypeOf<MailEngine['fetchHeaders']>().toEqualTypeOf<(ref: MessageRef) => Promise<Uint8Array>>();
    expectTypeOf<MailEngine['copy']>().toEqualTypeOf<
      (refs: MessageRef[], target: string) => Promise<Array<{ from: MessageRef; newUid: number | null }>>
    >();
    expectTypeOf<MailEngine['createFolder']>().toEqualTypeOf<
      (accountId: string, path: string) => Promise<string>
    >();
    expectTypeOf<MailEngine['renameFolder']>().toEqualTypeOf<
      (accountId: string, oldPath: string, newPath: string) => Promise<void>
    >();
    expectTypeOf<MailEngine['deleteFolder']>().toEqualTypeOf<
      (accountId: string, path: string) => Promise<void>
    >();
  });
});
