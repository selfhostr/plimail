// Tells the operator when the https of APP_URL is not what the requests show, instead of refusing anyone: the log
// once per process, the administration (`https` of GET /api/health) for a day.

import type { Logger } from '@plimail/core';
import type { MiddlewareHandler } from 'hono';
import { LOOPBACK_HOSTS } from './config.ts';
import type { ApiConfig, AppEnv } from './env.ts';
import { browserPage, requestIsSecure } from './middleware.ts';

const KEEP_MS = 24 * 3_600_000;

type Finding = 'proxySilent' | 'plainHttp';

const MESSAGES: Record<Finding, string> = {
  proxySilent:
    'browsers use Plimail over https, but the reverse proxy does not say so: make it send "X-Forwarded-Proto: https" (nginx: proxy_set_header X-Forwarded-Proto $scheme) and check TRUST_PROXY_HOPS. Cookies are protected anyway, Strict-Transport-Security is not sent',
  plainHttp:
    'someone uses Plimail over plain http although APP_URL is https: their password and session can be read on the network; open the https address, and have the proxy redirect http to it',
};

export class HttpsWatch {
  private readonly seenAt: Partial<Record<Finding, number>> = {};
  private readonly said = new Set<Finding>();
  private readonly log: Pick<Logger, 'warn'>;
  private readonly now: () => number;

  constructor(log: Pick<Logger, 'warn'>, now: () => number = Date.now) {
    this.log = log;
    this.now = now;
  }

  saw(finding: Finding): void {
    this.seenAt[finding] = this.now();
    if (this.said.has(finding)) return;
    this.said.add(finding);
    this.log.warn({}, MESSAGES[finding]);
  }

  /** The proxy says https now. */
  proxySpoke(): void {
    delete this.seenAt.proxySilent;
  }

  state(): Record<Finding, boolean> {
    const recent = (f: Finding) => this.now() - (this.seenAt[f] ?? Number.NEGATIVE_INFINITY) < KEEP_MS;
    return { proxySilent: recent('proxySilent'), plainHttp: recent('plainHttp') };
  }
}

/** Looks at the requests of signed-in people only: anyone can write any header. */
export function watchHttps(
  watch: HttpsWatch,
  config: Pick<ApiConfig, 'appUrl' | 'trustProxy'>,
): MiddlewareHandler<AppEnv> {
  const https = config.appUrl?.startsWith('https:') ?? false;
  return async (c, next) => {
    await next();
    const session = c.get('session') as AppEnv['Variables']['session'] | undefined;
    // An app with a token writes no Origin, and its address is typed by hand: it says nothing of the browsers.
    if (!https || !session?.userId || session.deviceId || session.apiToken) return;
    if (requestIsSecure(c, config.trustProxy)) return watch.proxySpoke();
    const page = browserPage(c, config.appUrl);
    if (page?.protocol === 'https:') watch.saw('proxySilent');
    // On the machine itself nothing travels on a network.
    else if (page && !LOOPBACK_HOSTS.has(page.hostname)) watch.saw('plainHttp');
  };
}
