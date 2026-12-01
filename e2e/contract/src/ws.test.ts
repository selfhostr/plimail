import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { findWsValidator, validateFrames } from './ws.ts';

const frames = (...events: unknown[]) =>
  events.map((e) => ({ at: 0, raw: typeof e === 'string' ? e : JSON.stringify(e) }));

describe('findWsValidator', () => {
  it('uses a union schema of every server event', () => {
    const WsServerEvent = z.discriminatedUnion('type', [
      z.object({ type: z.literal('connected') }),
      z.object({ type: z.literal('new_mail'), accountId: z.string() }),
    ]);
    const validator = findWsValidator({ WsServerEvent });
    expect(validator?.source).toBe('WsServerEvent');
    const report = validateFrames(
      frames({ type: 'connected' }, { type: 'new_mail', accountId: 1 }, 'not json'),
      validator as NonNullable<typeof validator>,
    );
    expect(report.total).toBe(3);
    expect(report.byType).toEqual({ connected: 1, new_mail: 1 });
    expect(report.problems).toHaveLength(2);
  });

  it('uses a record of schemas by type, and refuses an unknown type', () => {
    const validator = findWsValidator({
      wsEvents: { connected: z.object({ type: z.literal('connected') }) },
    });
    expect(validator?.source).toBe('wsEvents');
    const report = validateFrames(
      frames({ type: 'connected' }, { type: 'mystery' }),
      validator as NonNullable<typeof validator>,
    );
    expect(report.problems).toEqual([expect.stringMatching(/"mystery" is not in the contract/)]);
  });

  it('finds nothing in a contract without WebSocket schemas', () => {
    expect(findWsValidator({ authRoutes: [] })).toBeNull();
  });
});
