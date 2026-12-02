// What main.ts hands the real mail engine and the WebSocket hub, kept out of main.ts so it is tested.
import type { CreateMailEngineOptions } from '@plimail/imap';
import type { MailConnections } from './auth/services.ts';
import { WsHub, type WsHubOptions } from './ws/hub.ts';

/** The hub, starting the user's accounts whenever one of their sockets connects (specs/ws.md, step 4). */
export function createWsHub(opts: Omit<WsHubOptions, 'onConnect'> & { mail: MailConnections }): WsHub {
  const { mail, ...hub } = opts;
  return new WsHub({ ...hub, onConnect: async (userId) => mail.connectUser(userId) });
}

export type EngineHooks = Required<Pick<CreateMailEngineOptions, 'ruleForwarder' | 'onNewMessages'>>;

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
  });
  return {
    engine,
    bindHooks(hooks) {
      bound = hooks;
    },
  };
}
