// What main.ts hands the real mail engine and the WebSocket hub, kept out of main.ts so it is tested.
import type { Logger } from '@plimail/core';
import type { HostPolicy } from '@plimail/imap';
import type { ConnectionSettings } from './accounts/store.ts';
import type { MailConnections } from './auth/services.ts';
import type { NewMessagesHook } from './calendar/inviteRecorder.ts';
import { calendarRuntime } from './calendar/runtime.ts';
import { envFlag } from './config.ts';
import type { AppDeps } from './env.ts';
import { engineMailbox } from './send/engineMailbox.ts';
import { createRuleForwarder, pgAccountOwner, type RuleForwarder } from './send/ruleForwarder.ts';
import type { SmtpConnector } from './send/sending.ts';
import type { SendStore } from './send/store.ts';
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

/** The engine's inbox-rule forwards and its new-messages hook (#115, #105). */
export type EngineHooks = { ruleForwarder: RuleForwarder; onNewMessages: NewMessagesHook };

/**
 * Stand-ins for {@link EngineHooks}, given to the engine when it is built. The real hooks need the engine
 * (the forwarder reads the message through it, the invitation recorder hangs off AppDeps), so `bind` hands
 * them over afterwards. A forward before that throws, so its message stays where it is; new messages before
 * it are left to the invitation catch-up.
 */
export function lateEngineHooks(log: Pick<Logger, 'warn'>): EngineHooks & { bind(hooks: EngineHooks): void } {
  let bound: EngineHooks | undefined;
  return {
    ruleForwarder: (req) => {
      if (!bound) return Promise.reject(new Error('rule forwarder not bound yet'));
      return bound.ruleForwarder(req);
    },
    onNewMessages: async (event) => {
      if (!bound) {
        log.warn({ accountId: event.accountId }, 'new messages before the invitation hook was bound');
        return;
      }
      await bound.onNewMessages(event);
    },
    bind(hooks) {
      bound = hooks;
    },
  };
}

/** The real hooks: a rule forward goes out over the account's SMTP, new invitations are recorded. */
export function engineHooks(
  deps: AppDeps,
  send: { store: Pick<SendStore, 'account' | 'message'>; smtp: SmtpConnector },
): EngineHooks {
  return {
    ruleForwarder: createRuleForwarder({
      store: send.store,
      ownerOf: pgAccountOwner(deps.db),
      mailbox: engineMailbox(deps.engine),
      smtp: send.smtp,
      key: deps.config.encryptionKey,
      log: deps.log,
    }),
    onNewMessages: calendarRuntime(deps).newMessagesHook(),
  };
}
