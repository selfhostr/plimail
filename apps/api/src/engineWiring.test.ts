import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CreateMailEngineOptions } from '@plimail/imap';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ConnectionSettings } from './accounts/store.ts';
import { ConnectionPolicy } from './accounts/support.ts';
import { RecordingMailConnections } from './auth/services.ts';
import { envFlag } from './config.ts';
import { createEngineWithHooks, createWsHub, engineHostPolicy } from './engineWiring.ts';
import { createTestDeps, loginCookie } from './testing.ts';

const settings = (s: Partial<ConnectionSettings> = {}): ConnectionSettings => ({
  allowPrivateHosts: false,
  allowInsecureTls: false,
  allowNonstandardPorts: false,
  ...s,
});

describe('engineHostPolicy', () => {
  it('follows the admin settings, never more lenient by default', async () => {
    const policy = engineHostPolicy({ get: async () => settings() }, {});
    expect(await policy()).toEqual({ allowInsecureTls: false, allowPrivateHosts: false });
    const lax = engineHostPolicy(
      { get: async () => settings({ allowInsecureTls: true, allowPrivateHosts: true }) },
      {},
    );
    expect(await lax()).toEqual({ allowInsecureTls: true, allowPrivateHosts: true });
  });

  it('lets ALLOW_PRIVATE_IMAP_HOSTS (1 or true) allow private hosts, and nothing else', async () => {
    const get = async () => settings();
    for (const v of ['1', 'true']) {
      expect(await engineHostPolicy({ get }, { ALLOW_PRIVATE_IMAP_HOSTS: v })()).toEqual({
        allowInsecureTls: false,
        allowPrivateHosts: true,
      });
      expect(envFlag(v)).toBe(true);
    }
    for (const v of ['yes', 'TRUE', '0', '']) {
      expect((await engineHostPolicy({ get }, { ALLOW_PRIVATE_IMAP_HOSTS: v })()).allowPrivateHosts).toBe(
        false,
      );
      expect(envFlag(v)).toBe(false);
    }
  });

  it('reads through the routes cache, so an admin change reaches the next connect', async () => {
    let stored = settings();
    let loads = 0;
    const cache = new ConnectionPolicy(async () => {
      loads++;
      return stored;
    });
    const policy = engineHostPolicy(cache, {});
    await policy();
    await policy();
    expect(loads).toBe(1);
    stored = settings({ allowInsecureTls: true });
    cache.invalidate();
    expect((await policy()).allowInsecureTls).toBe(true);
  });
});

describe('createWsHub', () => {
  it('starts the accounts of the user whose socket connects', async () => {
    const deps = createTestDeps();
    const mail = new RecordingMailConnections();
    const hub = createWsHub({
      sessions: deps.sessions,
      sessionSecret: deps.config.sessionSecret,
      appUrl: deps.config.appUrl,
      production: false,
      log: deps.log,
      mail,
    });
    const server = createServer((_req, res) => res.end());
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { cookie: await loginCookie(deps, { userId: 'u9' }) },
      });
      await new Promise((r) => ws.once('message', r));
      for (let i = 0; i < 100 && mail.connected.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(mail.connected).toEqual(['u9']);
      ws.terminate();
    } finally {
      for (const c of hub.wss.clients) c.terminate();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('createEngineWithHooks', () => {
  const base = {
    db: {} as CreateMailEngineOptions['db'],
    config: { encryptionKey: 'k' },
    log: {} as CreateMailEngineOptions['log'],
    tokens: { getAccessToken: async () => 'access-token' },
    policy: {},
  };
  const forward = { accountId: 'a1', ruleId: 'r1', messageRowId: 'm1', recipient: 'x@example.com' };
  const event = { accountId: 'a1', folder: 'INBOX', messages: [] };

  it('passes the OAuth tokens, the rule forwarder and the new messages hook to the engine factory', () => {
    const seen: CreateMailEngineOptions[] = [];
    const { engine } = createEngineWithHooks((opts) => {
      seen.push(opts);
      return 'engine';
    }, base);
    expect(engine).toBe('engine');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject(base);
    expect(seen[0]?.ruleForwarder).toBeTypeOf('function');
    expect(seen[0]?.onNewMessages).toBeTypeOf('function');
    expect(seen[0]?.onRuleProblem).toBeTypeOf('function');
  });

  it('calls the hooks bound after the engine was built', async () => {
    let opts: CreateMailEngineOptions | undefined;
    const { bindHooks } = createEngineWithHooks((o) => {
      opts = o;
    }, base);
    const forwards: unknown[] = [];
    const events: unknown[] = [];
    const problems: unknown[] = [];
    bindHooks({
      onRuleProblem: (p) => {
        problems.push(p);
      },
      ruleForwarder: async (req) => {
        forwards.push(req);
        return 'loop';
      },
      onNewMessages: async (e) => {
        events.push(e);
      },
    });
    expect(await opts?.ruleForwarder?.(forward)).toBe('loop');
    await opts?.onNewMessages?.(event);
    const problem = { accountId: 'a1', ruleId: 'r1', kind: 'move_failed' as const, detail: 'X' };
    opts?.onRuleProblem?.(problem);
    expect(forwards).toEqual([forward]);
    expect(events).toEqual([event]);
    expect(problems).toEqual([problem]);
  });

  it('fails a forward and skips new messages until the hooks are bound', async () => {
    let opts: CreateMailEngineOptions | undefined;
    createEngineWithHooks((o) => {
      opts = o;
    }, base);
    await expect(opts?.ruleForwarder?.(forward)).rejects.toThrow('not bound');
    await expect(opts?.onNewMessages?.(event)).resolves.toBeUndefined();
    expect(() =>
      opts?.onRuleProblem?.({ accountId: 'a1', ruleId: 'r1', kind: 'move_failed', detail: null }),
    ).not.toThrow();
  });
});
