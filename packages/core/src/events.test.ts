import type { EngineEvent } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { EventBus } from './events.ts';

const ev: EngineEvent = { type: 'folders_synced', accountId: 'a' };

describe('EventBus', () => {
  it('delivers only to the targeted user plus global listeners', () => {
    const bus = new EventBus();
    const got: string[] = [];
    bus.subscribe((u) => got.push(`u1:${u}`), 'u1');
    bus.subscribe((u) => got.push(`u2:${u}`), 'u2');
    bus.subscribe((u) => got.push(`all:${u}`));
    bus.publish('u1', ev);
    expect(got.sort()).toEqual(['all:u1', 'u1:u1']);
  });
  it('passes the event through', () => {
    const bus = new EventBus();
    let seen: EngineEvent | undefined;
    bus.subscribe((_, e) => {
      seen = e;
    }, 'u');
    bus.publish('u', ev);
    expect(seen).toBe(ev);
  });
  it('isolates a throwing listener and reports it', () => {
    const errors: unknown[] = [];
    const bus = new EventBus((e) => errors.push(e));
    let ran = 0;
    bus.subscribe(() => {
      throw new Error('bad');
    }, 'u');
    bus.subscribe(() => {
      ran++;
    }, 'u');
    bus.subscribe(() => {
      ran++;
    });
    expect(() => bus.publish('u', ev)).not.toThrow();
    expect(ran).toBe(2);
    expect(errors).toHaveLength(1);
  });
  it('survives a throwing error reporter', () => {
    const bus = new EventBus(() => {
      throw new Error('reporter');
    });
    let ran = false;
    bus.subscribe(() => {
      throw new Error('bad');
    }, 'u');
    bus.subscribe(() => {
      ran = true;
    }, 'u');
    bus.publish('u', ev);
    expect(ran).toBe(true);
  });
  it('unsubscribes', () => {
    const bus = new EventBus();
    let n = 0;
    const off = bus.subscribe(() => {
      n++;
    }, 'u');
    bus.publish('u', ev);
    off();
    bus.publish('u', ev);
    expect(n).toBe(1);
  });
});
