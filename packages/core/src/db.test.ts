import { EventEmitter } from 'node:events';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { ServerBusyError } from './budget.ts';
import { asUser, CONNECT_TIMEOUT_MS, createPool, poolOptions, shareConnections } from './db.ts';
import { createLogger } from './logger.ts';

describe('createPool', () => {
  it('logs pool errors instead of letting them crash the process', async () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    const pool = createPool({ databaseUrl: 'postgres://u:p@127.0.0.1:1/d' }, log);
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
    expect(() => pool.emit('error', new Error('idle client died'), {} as never)).not.toThrow();
    expect(lines.join('')).toContain('idle client died');
    await pool.end();
  });

  it('logs the error of a client that is in use, once, and not that of an idle one a second time', () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    const pool = createPool({ databaseUrl: 'postgres://u:p@127.0.0.1:1/d' }, log);
    const client = new EventEmitter() as unknown as pg.Client;
    pool.emit('connect', client);
    expect(client.listenerCount('error')).toBe(1);
    // in use: only our listener
    expect(() => client.emit('error', new Error('connection terminated'))).not.toThrow();
    expect(lines.join('')).toContain('postgres client error');
    // idle: the pool's listener is there too, and logs; ours says nothing
    lines.length = 0;
    client.on('error', (err) => pool.emit('error', err, client));
    client.emit('error', new Error('idle one'));
    expect(lines.filter((l) => l.includes('idle one'))).toHaveLength(1);
    void pool.end();
  });
});

describe('poolOptions', () => {
  it('bounds the wait for a connection and sets the statement timeout from the config', () => {
    expect(
      poolOptions({ databaseUrl: 'postgres://h/d', dbPoolMax: 25, dbStatementTimeoutMs: 30_000 }),
    ).toEqual({
      connectionString: 'postgres://h/d',
      max: 25,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      statement_timeout: 30_000,
    });
  });

  it('keeps 10 connections and no statement timeout when the config says nothing or 0', () => {
    expect(poolOptions({ databaseUrl: 'postgres://h/d' })).toEqual({
      connectionString: 'postgres://h/d',
      max: 10,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    expect(poolOptions({ databaseUrl: 'postgres://h/d', dbStatementTimeoutMs: 0 })).not.toHaveProperty(
      'statement_timeout',
    );
  });
});

describe('shareConnections', () => {
  /** A pool of `max` connections, first come first served, as pg.Pool. */
  function fakePool(max: number) {
    let free = max;
    const waiting: Array<() => void> = [];
    const connect = async () => {
      if (free === 0) await new Promise<void>((go) => waiting.push(go));
      else free--;
      const client = {
        release: () => {
          const next = waiting.shift();
          if (next) next();
          else free++;
        },
      };
      return client as unknown as pg.PoolClient;
    };
    return { pool: { connect, end: async () => {}, options: {} as pg.PoolOptions }, free: () => free };
  }
  const soon = () => new Promise((r) => setImmediate(r));

  it('one user with many slow requests leaves connections to the others', async () => {
    const { pool, free } = fakePool(10);
    const shared = shareConnections(pool, 10);
    let finish = () => {};
    const slow = new Promise<void>((r) => {
      finish = r;
    });
    const request = async () => {
      const c = await shared.connect();
      await slow;
      c.release();
    };
    const greedy = Array.from({ length: 20 }, () => asUser('greedy', request));
    await soon();
    expect(free()).toBe(7);
    // somebody else, and the process's own work
    await asUser('other', async () => (await shared.connect()).release());
    (await shared.connect()).release();
    finish();
    await Promise.all(greedy);
    expect(free()).toBe(10);
  });

  it('requests that need a second connection inside a transaction never wait for each other', async () => {
    const { pool, free } = fakePool(10);
    const shared = shareConnections(pool, 10);
    const request = async () => {
      const outer = await shared.connect();
      await soon();
      const inner = await shared.connect();
      inner.release();
      outer.release();
    };
    await Promise.all(Array.from({ length: 30 }, () => asUser('u', request)));
    expect(free()).toBe(10);
  });

  it('what a request leaves running is not counted as its user', async () => {
    const { pool, free } = fakePool(10);
    const shared = shareConnections(pool, 10);
    let later: Promise<Array<{ release(): void }>> | undefined;
    await asUser('u', async () => {
      later = soon().then(() => Promise.all(Array.from({ length: 6 }, () => shared.connect())));
    });
    const clients = await later;
    expect(free()).toBe(4);
    for (const c of clients ?? []) c.release();
  });

  it('a request that finds no place in time is told the server is busy, once, however many queries it had', async () => {
    const { pool, free } = fakePool(10);
    const shared = shareConnections(pool, 10, 20);
    const held = await Promise.all(
      Array.from({ length: 3 }, () => {
        let end = () => {};
        const open = new Promise<void>((r) => {
          end = r;
        });
        const done = asUser('u', async () => {
          const c = await shared.connect();
          await open;
          c.release();
        });
        return { end: () => end(), done };
      }),
    );
    let told = 0;
    const work = asUser(
      'u',
      () => Promise.allSettled([shared.connect(), shared.connect()]),
      () => told++,
    );
    for (const r of await work) expect(r).toMatchObject({ reason: expect.any(ServerBusyError) });
    await asUser(
      'other',
      async () => (await shared.connect()).release(),
      () => told++,
    );
    expect(told).toBe(1);
    for (const h of held) h.end();
    await Promise.all(held.map((h) => h.done));
    expect(free()).toBe(10);
  });

  it('a full pool is busy too, a database that is down stays an error', async () => {
    const failing = (message: string) =>
      shareConnections(
        {
          connect: async () => Promise.reject(new Error(message)),
          end: async () => {},
          options: {} as never,
        },
        10,
      );
    const err = (message: string) => asUser('u', () => failing(message).connect()).catch((e) => e);
    expect(await err('timeout exceeded when trying to connect')).toBeInstanceOf(ServerBusyError);
    expect(await err('connect ECONNREFUSED')).not.toBeInstanceOf(ServerBusyError);
  });
});
