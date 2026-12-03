import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { MailCategory } from './api/mail-actions.ts';
import {
  type AccountHealth,
  type AccountState,
  ENGINE_EVENT_TYPES,
  type EngineEvent,
  type EngineEventOf,
  type HeadersWithFlags,
  type MailEngine,
  type MarkAllReadOptions,
  type MessageCategory,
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

describe('engine categories', () => {
  it('take the categories the API accepts', () => {
    expectTypeOf<MessageCategory>().toEqualTypeOf<z.infer<typeof MailCategory>>();
    expectTypeOf<Parameters<MailEngine['setCategory']>[2]>().toEqualTypeOf<MessageCategory>();
    expect(MailCategory.options).toEqual(['primary', 'newsletter', 'promotion', 'automated', 'social']);
  });

  it('report null when categorization is off', () => {
    expectTypeOf<ReturnType<MailEngine['recategorize']>>().toEqualTypeOf<Promise<number | null>>();
    expectTypeOf<ReturnType<MailEngine['setCategory']>>().toEqualTypeOf<Promise<string[]>>();
  });
});

describe('MailEngine surface of the engine batch (#163)', () => {
  it('fetchHeaders returns the flags only when asked', () => {
    const engine = {} as MailEngine;
    const ref = {} as MessageRef;
    expectTypeOf(() => engine.fetchHeaders(ref)).returns.toEqualTypeOf<Promise<Uint8Array>>();
    expectTypeOf(() => engine.fetchHeaders(ref, { withFlags: true })).returns.toEqualTypeOf<
      Promise<HeadersWithFlags>
    >();
  });

  it("health carries the engine's verdict, and a polled account is a mode of its own", () => {
    expectTypeOf<AccountHealth['problem']>().toEqualTypeOf<string | null>();
    expectTypeOf<AccountHealth['state']>().toEqualTypeOf<AccountState>();
    expectTypeOf<'poll'>().toExtend<AccountHealth['mode']>();
  });

  it('markAllRead takes the bracket the engine already accepts (begin, then end once the server confirmed)', () => {
    expectTypeOf<NonNullable<MarkAllReadOptions['marker']>>().toEqualTypeOf<{ begin(): void; end(): void }>();
  });
});
