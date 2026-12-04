import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BACKFILL_MAX_RETRIES,
  BACKFILL_PACE_MS,
  BACKFILL_PAUSE_MS,
  backfillBodies,
  backfillBodiesOnce,
  QUIET_WINDOW_MS,
} from './prefetch.ts';
import type { BodyRef } from './service.ts';

const all: BodyRef[] = [1, 2, 3, 4, 5].map((n) => ({ id: `m${n}`, accountId: 'a', folder: 'INBOX', uid: n }));
const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };

function setup(fetchBody: (ref: BodyRef) => Promise<unknown>, extra: Record<string, unknown> = {}) {
  let clock = 1_000_000;
  const sleeps: number[] = [];
  const asked: string[][] = [];
  const deps = {
    db: {} as never,
    log,
    // newest first, minus what this run already tried, as the SQL does
    list: async (_a: string, limit: number, skip: ReadonlySet<string>) => {
      asked.push([...skip]);
      return all.filter((r) => !skip.has(r.id)).slice(0, limit);
    },
    now: () => clock,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock += ms;
    },
    bodies: { fetchBody: fetchBody as never, lastUserActivity: () => 0 },
    ...extra,
  };
  return { deps, sleeps, asked };
}

describe('backfillBodiesOnce', () => {
  it('fetches every missing body newest first, in the background, one every 2 seconds, then stops by itself', async () => {
    const calls: Array<[string, unknown]> = [];
    const { deps, sleeps } = setup(async (r) => {
      calls.push([r.id, undefined]);
      return {};
    });
    const fetchBody = vi.fn(async (r: BodyRef, _o?: unknown) => {
      calls.push([r.id, _o]);
      return {};
    });
    calls.length = 0;
    const out = await backfillBodiesOnce(
      { ...deps, bodies: { ...deps.bodies, fetchBody: fetchBody as never } },
      'a',
    );
    expect(out).toEqual({ fetched: 5, stopped: 'done' });
    expect(calls.map(([id]) => id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    for (const [, opts] of calls) expect(opts).toEqual({ background: true });
    expect(sleeps.filter((ms) => ms === BACKFILL_PACE_MS)).toHaveLength(5);
  });

  it('never asks twice for a message that stayed empty', async () => {
    const { deps, asked } = setup(async () => ({ html: null, text: null }));
    await backfillBodiesOnce(deps, 'a');
    expect(asked.at(-1)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
  });

  it('waits out the engine cooldown and the user quiet window before a fetch', async () => {
    const { deps, sleeps } = setup(async () => ({}), {
      cooldownUntil: () => new Date(1_000_000 + 60_000).toISOString(),
    });
    await backfillBodiesOnce(deps, 'a');
    expect(sleeps[0]).toBe(60_000);
    const quiet = setup(async () => ({}));
    await backfillBodiesOnce(
      { ...quiet.deps, bodies: { ...quiet.deps.bodies, lastUserActivity: () => 1_000_000 } },
      'a',
    );
    expect(quiet.sleeps[0]).toBe(QUIET_WINDOW_MS);
  });

  it('stops at the first refusal or auth failure, without another fetch', async () => {
    const fetchBody = vi.fn(async () => {
      throw Object.assign(new Error('Command failed'), {
        responseText: 'AUTHENTICATIONFAILED Invalid credentials',
      });
    });
    const { deps } = setup(fetchBody);
    const out = await backfillBodiesOnce(deps, 'a');
    expect(out).toEqual({ fetched: 0, stopped: 'refusal' });
    expect(fetchBody).toHaveBeenCalledTimes(1);
  });

  it('skips a message that fails, and stops after three failures in a row', async () => {
    const fetchBody = vi.fn(async () => {
      throw new Error('boom');
    });
    const { deps } = setup(fetchBody);
    expect(await backfillBodiesOnce(deps, 'a')).toEqual({ fetched: 0, stopped: 'errors' });
    expect(fetchBody).toHaveBeenCalledTimes(3);
  });

  it('stops when aborted', async () => {
    const ac = new AbortController();
    const { deps } = setup(async () => {
      ac.abort();
      return {};
    });
    expect(await backfillBodiesOnce(deps, 'a', { signal: ac.signal })).toEqual({
      fetched: 1,
      stopped: 'aborted',
    });
  });
});

describe('backfillBodies', () => {
  const refused = () => {
    throw Object.assign(new Error('x'), { responseText: 'AUTHENTICATIONFAILED Invalid credentials' });
  };

  it('pauses 15 minutes after a refusal and tries again, at most twice', async () => {
    const fetchBody = vi.fn(async () => refused());
    const { deps, sleeps } = setup(fetchBody);
    const out = await backfillBodies(deps, 'a');
    expect(out.stopped).toBe('refusal');
    expect(fetchBody).toHaveBeenCalledTimes(BACKFILL_MAX_RETRIES + 1);
    expect(sleeps.filter((ms) => ms === BACKFILL_PAUSE_MS)).toHaveLength(BACKFILL_MAX_RETRIES);
  });

  it('carries on after a pause when the provider lets us back in', async () => {
    let n = 0;
    const { deps } = setup(async () => {
      if (++n === 1) refused();
      return {};
    });
    expect(await backfillBodies(deps, 'a')).toEqual({ fetched: 5, stopped: 'done' });
  });
});

describe('the fetch is read-only', () => {
  it('imapflow reads bodies with BODY.PEEK / BINARY.PEEK only', () => {
    const root = dirname(createRequire(import.meta.url).resolve('imapflow/package.json'));
    const src = readFileSync(join(root, 'dist', 'esm', 'commands', 'fetch.js'), 'utf8');
    expect(src).toMatch(/\.PEEK/);
    expect(src).toMatch(/\.PEEK`/);
    expect(src).not.toMatch(/value:\s*['"`]BODY['"`]/);
  });

  it('the body download never stores flags, moves or deletes', () => {
    const dir = dirname(new URL(import.meta.url).pathname);
    for (const f of ['download.ts', 'service.ts', 'prefetch.ts']) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/messageFlags(Add|Set|Remove)|messageMove|messageDelete|\.expunge\(/);
    }
  });
});
