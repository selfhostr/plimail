import type { Database } from '@plimail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionManagerOptions } from '../conn/manager.ts';
import type { HostPolicySource } from '../conn/types.ts';

// Every IMAP connection the engine opens (pool, IDLE, sync sessions, previews) goes through the one
// ConnectionManager createMailEngine builds: the policy it hands over is the admin's, never its own.
const built: ConnectionManagerOptions[] = [];
vi.mock('../conn/manager.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../conn/manager.ts')>();
  return {
    ...real,
    ConnectionManager: class {
      constructor(opts: ConnectionManagerOptions) {
        built.push(opts);
      }
      on() {
        return () => {};
      }
      async shutdown() {}
    },
  };
});

const { createMailEngine } = await import('./index.ts');

const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

function managerPolicy(policy: HostPolicySource, env: Record<string, string> = {}) {
  built.length = 0;
  const engine = createMailEngine({
    db: {} as Database,
    config: { encryptionKey: '0'.repeat(64) },
    log: silent,
    policy,
    env,
  });
  void engine.shutdown();
  expect(built).toHaveLength(1);
  return built[0]?.policy;
}

describe('createMailEngine policy', () => {
  afterEach(() => {
    built.length = 0;
  });

  it('fails closed: an empty policy reaches the connections as is (STARTTLS, certificates, public hosts)', () => {
    expect(managerPolicy({})).toEqual({});
  });

  it('hands over the admin policy function, read by the connector before every connect', () => {
    const read = async () => ({ allowInsecureTls: true, allowPrivateHosts: true });
    expect(managerPolicy(read)).toBe(read);
  });

  it('no longer lets ALLOW_PRIVATE_IMAP_HOSTS widen the policy: the caller folds it in', () => {
    expect(managerPolicy({}, { ALLOW_PRIVATE_IMAP_HOSTS: 'true' })).toEqual({});
  });
});
