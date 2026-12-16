// The sender's domain icon in the message list (contract senderFaviconsRoutes,
// specs/api/sender-favicons.md). Fetching and caching live in mail/senderFavicon.ts.
import { senderFaviconsRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import { UserLimiter } from '../mail/imageProxy.ts';
import { type Outbound, systemOutbound } from '../mail/outbound.ts';
import {
  FAVICON_RATE,
  FAVICON_TTL_MS,
  FaviconCache,
  type FaviconResult,
  faviconProviderFrom,
  normalizeSenderDomain,
  registrableDomain,
  resolveFavicon,
} from '../mail/senderFavicon.ts';
import type { RouteModule } from '../route.ts';

/** Fetches of cache misses running at once for one user; the others wait. */
const PER_USER = 4;

const IMAGE_CACHE_CONTROL = `private, max-age=${FAVICON_TTL_MS.image / 1000}`;

/** Every answer but the image: empty, never cached (the preference and the rate limit can change). */
const empty = (c: Context<AppEnv>, status: 400 | 404 | 429, headers: Record<string, string> = {}) =>
  c.body(null, status, { 'Cache-Control': 'private, no-store', ...headers }) as unknown as Response;

export type SenderFaviconOptions = {
  outbound?: Outbound;
  cache?: FaviconCache;
  now?: () => number;
  /** Icon service of the last fallback; default from PLIMAIL_FAVICON_PROVIDER. */
  provider?: string;
  /** How a first read of another user's cache entry waits out the fetch time (tests record it). */
  sleep?: (ms: number) => Promise<void>;
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function senderFaviconRoutes(opts: SenderFaviconOptions = {}): RouteModule {
  const outbound = opts.outbound ?? systemOutbound();
  const cache = opts.cache ?? new FaviconCache(opts.now);
  const limiter = new UserLimiter(PER_USER);
  const sleep = opts.sleep ?? realSleep;
  const provider = 'provider' in opts ? opts.provider : faviconProviderFrom(process.env);
  return (api) => {
    const { db, auth } = api.deps;
    api.route(
      senderFaviconsRoutes[0],
      async (c, { params }) => {
        const userId = c.get('userId');
        const row = await db
          .selectFrom('users')
          .select('preferences')
          .where('id', '=', userId)
          .executeTakeFirst();
        const prefs = (row?.preferences ?? {}) as Record<string, unknown>;
        if (prefs.senderFavicons === false) return empty(c, 404);

        const normalized = normalizeSenderDomain(params.domain);
        if (!normalized) return empty(c, 400);

        const limit = auth.limiter.consume(
          `sender-favicon:${userId}`,
          FAVICON_RATE.max,
          FAVICON_RATE.windowMs,
        );
        if (limit.limited)
          return empty(c, 429, { 'Retry-After': String(Math.max(1, Math.ceil(limit.resetMs / 1000))) });

        // Never the sender's own subdomain: a per-recipient host would turn our fetch into a read receipt.
        const domain = registrableDomain(normalized);
        if (!domain) return empty(c, 404);
        // A hit is as slow as the miss was, the first time this user reads it: the cache is shared, so an
        // instant answer would reveal that another user had mail from the domain.
        const cached = cache.read(domain, userId);
        let result: FaviconResult;
        if (cached) {
          if (cached.delayMs > 0) await sleep(cached.delayMs);
          result = cached.result;
        } else {
          result = await limiter.run(userId, () =>
            resolveFavicon(domain, { outbound, cache, now: opts.now, provider }),
          );
          cache.markRead(domain, userId);
        }
        // The iPhone app keeps a plain 404 for the session but asks again after a transient one.
        if (result.kind !== 'image') return empty(c, 404, { 'X-Favicon-Miss': result.reason });
        return new Response(result.bytes, {
          status: 200,
          headers: {
            'Content-Type': result.type,
            'Content-Length': String(result.bytes.byteLength),
            'Cache-Control': IMAGE_CACHE_CONTROL,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Referrer-Policy': 'no-referrer',
          },
        });
      },
      { onInvalid: (c) => empty(c, 400) },
    );
  };
}
