// Builds the production CalendarServices from what main.ts already has.
import type { OAuthTokenSource } from '@plimail/smtp';
import type { AccountsDeps } from '../accounts/deps.ts';
import type { AppDeps } from '../env.ts';
import { engineInvitePartReader } from '../mail/inviteParts.ts';
import { createCaldavDiscovery } from './discovery.ts';
import { smtpInviteMailer } from './mailer.ts';
import type { CalendarServices } from './services.ts';
import { caldavTransport, pinnedFetch } from './transport.ts';

export function createCalendarServices(opts: {
  accounts: AccountsDeps;
  engine: AppDeps['engine'];
  log: AppDeps['log'];
  /** Access tokens of OAuth accounts, for invitations sent from them. */
  tokens?: OAuthTokenSource;
}): CalendarServices {
  const { accounts } = opts;
  const transport = caldavTransport(accounts.resolveHost);
  return {
    encryptionKey: accounts.encryptionKey,
    transport,
    mailer: smtpInviteMailer({
      store: accounts.store,
      policy: accounts.policy,
      encryptionKey: accounts.encryptionKey,
      log: opts.log,
      resolveHost: accounts.resolveHost,
      ...(opts.tokens ? { tokens: opts.tokens } : {}),
    }),
    parts: engineInvitePartReader(opts.engine),
    async fetchPublic(url, init) {
      return pinnedFetch(url, init ?? {}, { allowPrivate: false, plaintextPrivateOnly: false });
    },
    allowPrivateHosts: async () => (await accounts.policy.get()).allowPrivateHosts,
    caldavUrlFor: createCaldavDiscovery(accounts, transport.validateHost),
  };
}
