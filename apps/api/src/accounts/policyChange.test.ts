import type { Database } from '@plimail/core';
import { expect, it } from 'vitest';
import { reopenAfterPolicyChange } from './policyChange.ts';

const ON = { allowInsecureTls: true, allowPrivateHosts: true, allowNonstandardPorts: false };
const log = { info() {}, warn() {} };
const ROWS = [
  { id: 'tls', imap_tls: true, imap_skip_tls_verify: false },
  { id: 'starttls', imap_tls: false, imap_skip_tls_verify: false },
  { id: 'skips', imap_tls: true, imap_skip_tls_verify: true },
  { id: 'stopped', imap_tls: false, imap_skip_tls_verify: true },
];

async function run(after: Partial<typeof ON>) {
  const q = { select: () => q, where: () => q, execute: async () => ROWS };
  const calls: string[] = [];
  const engine = {
    stop: async (id: string) => void calls.push(`stop ${id}`),
    start: async (id: string) => void calls.push(`start ${id}`),
    health: (id: string) => ({ state: id === 'stopped' ? 'stopped' : 'idle' }),
  };
  const db = { selectFrom: () => q } as unknown as Database;
  await reopenAfterPolicyChange({ db, engine: engine as never, log }, ON, { ...ON, ...after }, 0);
  return calls;
}

it('opens again the sessions insecure TLS may have allowed, all closed first', async () => {
  expect(await run({ allowInsecureTls: false })).toEqual([
    'stop starttls',
    'stop skips',
    'start starttls',
    'start skips',
  ]);
});

it('opens every running session again when private hosts are no longer allowed', async () => {
  expect((await run({ allowPrivateHosts: false })).filter((c) => c.startsWith('start'))).toHaveLength(3);
});

it('leaves the sessions alone when nothing was turned off', async () => {
  expect(await run({ allowNonstandardPorts: true })).toEqual([]);
});
