// The account's last error as the accounts contract shows it (`sync_status`): real failures against Dovecot
// and Toxiproxy end in the right fixed reason, with the time of the latest failure, and the next good sync
// clears it.
import { lab, labUser, toxiproxy } from '@plimail/lab';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ConnectionManager, type ImapCredentials, syncErrorReason, type Timings } from '../src/index.ts';

// read only: nothing here writes to the mailbox
const lease = labUser('syncerr');
const USER = lease.user;
afterAll(() => lease.dispose());
const direct: ImapCredentials = {
  host: lab.host,
  port: lab.imap.port,
  secure: false,
  user: USER,
  pass: lab.password,
};
let proxy: toxiproxy.LabProxy;
beforeAll(async () => {
  proxy = await toxiproxy.createProxy('syncerr');
});
afterAll(() => proxy?.remove());

const silent = { error() {}, warn() {}, info() {}, debug() {}, child: () => silent };

function manager(creds: ImapCredentials, timings: Partial<Timings> = {}) {
  const m = new ConnectionManager({
    credentials: async () => creds,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    createClient: (o: ImapFlowOptions) => new ImapFlow(o),
    tick: async () => {},
    timings: { connectTimeoutMs: 2_000, ...timings },
    logger: silent as never,
  });
  current = m;
  return m;
}

async function until(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Starts the account, waits for its error, and returns the reason the accounts contract would show. */
async function failure(m: ConnectionManager, timeoutMs = 8_000) {
  const before = Date.now();
  await m.start(USER);
  await until(() => m.health(USER).lastError !== null, timeoutMs, 'the account error');
  const h = m.health(USER);
  expect(h.lastErrorAt).not.toBeNull();
  expect(Date.parse(h.lastErrorAt ?? '')).toBeGreaterThanOrEqual(before - 1);
  return { h, reason: syncErrorReason(h.lastErrorCode, h.lastError ?? '') };
}

let current: ConnectionManager | null = null;
afterEach(async () => {
  await current?.shutdown();
  current = null;
  await proxy.heal();
});

describe('sync error reasons on Dovecot', () => {
  it('a wrong password reads auth_refused', async () => {
    const { h, reason } = await failure(manager({ ...direct, pass: 'not-the-password' }));
    expect(h.lastErrorCode).toBe('auth_failed');
    expect(reason).toBe('auth_refused');
  });

  it('a port nobody listens on reads unreachable', async () => {
    // port 1 of the lab host: the connection is refused (a cut proxy still accepts through Docker, then closes)
    const { reason } = await failure(manager({ ...direct, port: 1 }));
    expect(reason).toBe('unreachable');
  });

  it('a connection the server end closes reads connection_lost', async () => {
    await proxy.cut();
    const { reason } = await failure(manager({ ...direct, port: proxy.port }));
    expect(reason).toBe('connection_lost');
  });

  it('a host that does not resolve reads unreachable', async () => {
    const { reason } = await failure(manager({ ...direct, host: 'imap.plimail-lab.invalid' }));
    expect(reason).toBe('unreachable');
  });

  it('TLS spoken to a plain-text port reads tls', async () => {
    const { reason } = await failure(manager({ ...direct, secure: true }));
    expect(reason).toBe('tls');
  });

  it('a server that never answers reads timeout', async () => {
    await proxy.hang();
    const { reason } = await failure(manager({ ...direct, port: proxy.port }), 10_000);
    expect(reason).toBe('timeout');
  });

  it('the error clears at the next good sync, and the last success moves', async () => {
    await proxy.cut();
    const m = manager(
      { ...direct, port: proxy.port },
      { healthCheckMs: 100, reconnectBaseMs: 300, reconnectMaxMs: 1_000, stableConnectionMs: 500 },
    );
    const { h } = await failure(m);
    expect(h.lastSyncAt).toBeNull();
    // a repeat of the same failure moves the time of the last error
    const first = Date.parse(h.lastErrorAt ?? '');
    await until(
      () => Date.parse(m.health(USER).lastErrorAt ?? '') > first,
      5_000,
      'a later failure of the same error',
    );
    await proxy.heal();
    await until(() => m.health(USER).lastError === null, 10_000, 'the error to clear');
    const after = m.health(USER);
    expect(after).toMatchObject({ lastError: null, lastErrorCode: null, lastErrorAt: null });
    expect(after.lastSyncAt).not.toBeNull();
  });
});
