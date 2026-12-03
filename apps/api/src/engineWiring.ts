// What main.ts hands the real mail engine and the WebSocket hub, kept out of main.ts so it is tested.
import type { CreateMailEngineOptions, HostPolicy } from '@plimail/imap';
import type { ConnectionSettings } from './accounts/store.ts';
import type { MailConnections } from './auth/services.ts';
import { envFlag } from './config.ts';
import { WsHub, type WsHubOptions } from './ws/hub.ts';

/**
 * The engine's connection policy, read before every IMAP connect from the admin settings
 * `allow_insecure_tls` and `allow_private_hosts`, through the routes' 30 s cache (an admin change
 * invalidates it). `ALLOW_PRIVATE_IMAP_HOSTS` (`1` or `true`, read with envFlag like the account
 * routes) allows private hosts whatever the setting says.
 */
export function engineHostPolicy(
  settings: { get(): Promise<ConnectionSettings> },
  env: Record<string, string | undefined>,
): () => Promise<HostPolicy> {
  const envPrivate = envFlag(env.ALLOW_PRIVATE_IMAP_HOSTS);
  return async () => {
    const s = await settings.get();
    return { allowInsecureTls: s.allowInsecureTls, allowPrivateHosts: s.allowPrivateHosts || envPrivate };
  };
}

/** The hub, starting the user's accounts whenever one of their sockets connects (specs/ws.md, step 4). */
export function createWsHub(opts: Omit<WsHubOptions, 'onConnect'> & { mail: MailConnections }): WsHub {
  const { mail, ...hub } = opts;
  return new WsHub({ ...hub, onConnect: async (userId) => mail.connectUser(userId) });
}

export type EngineHooks = Required<
  Pick<CreateMailEngineOptions, 'ruleForwarder' | 'onNewMessages' | 'onRuleProblem'>
>;

/**
 * Builds the engine with the inbox-rule forwarder (#88) and the invitation recorder (#105). Both need
 * services built from the engine itself (`deps.engine`), so the factory gets closures and `bindHooks`
 * sets the real hooks once they exist. main.ts binds them before the server listens and before any
 * account starts; until then a forward fails (its message stays where it is) and new messages are not
 * recorded (the invitation catch-up looks at recent mail again after start).
 */
export function createEngineWithHooks<E>(
  factory: (opts: CreateMailEngineOptions) => E,
  opts: Omit<CreateMailEngineOptions, keyof EngineHooks>,
): { engine: E; bindHooks(hooks: EngineHooks): void } {
  let bound: EngineHooks | undefined;
  const engine = factory({
    ...opts,
    ruleForwarder: async (req) => {
      if (!bound) throw new Error('rule forwarder not bound yet');
      return bound.ruleForwarder(req);
    },
    onNewMessages: async (event) => {
      await bound?.onNewMessages(event);
    },
    // A rule problem before the hooks are bound is only in the engine's log.
    onRuleProblem: (problem) => bound?.onRuleProblem(problem),
  });
  return {
    engine,
    bindHooks(hooks) {
      bound = hooks;
    },
  };
}
