// The selfhostr OAuth relay: specs/api/oauth.md, "The selfhostr relay". It forwards the browser of a provider's
// redirect to the instance that registered the state. It sees a code in transit, never a token or a verifier.
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { originMatches, parseOrigin } from './origin.ts';
import { RateLimiter } from './rateLimit.ts';
import { hashState, type Provider, STATE_RE, type StateStore } from './store.ts';

export type Log = (level: 'info' | 'warn' | 'error', msg: string, fields?: Record<string, unknown>) => void;

export type RelayDeps = {
  store: StateStore;
  /** Empty: any valid origin. */
  allowedOrigins?: string[];
  deniedOrigins?: string[];
  allowLocal?: boolean;
  registerPerMinute?: number;
  callbackPerMinute?: number;
  now?: () => number;
  clientAddress?: (c: Context) => string;
  log?: Log;
};

const PROVIDERS = new Set<string>(['google', 'microsoft']);
const ERROR_RE = /^[A-Za-z_]{1,64}$/;
const CODE_RE = /^[\x21-\x7e]{1,2048}$/;

export function createRelay(deps: RelayDeps): Hono {
  const now = deps.now ?? Date.now;
  const log: Log = deps.log ?? (() => {});
  const address = deps.clientAddress ?? (() => 'unknown');
  const allowLocal = deps.allowLocal ?? false;
  const allowed = deps.allowedOrigins ?? [];
  const denied = deps.deniedOrigins ?? [];
  const registerLimit = new RateLimiter(deps.registerPerMinute ?? 30, 60_000, now);
  const callbackLimit = new RateLimiter(deps.callbackPerMinute ?? 60, 60_000, now);

  const app = new Hono();
  const noStore = (c: Context) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
  };

  app.get('/health', (c) => c.json({ ok: true }));

  app.use(
    '/v1/states',
    bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'body too large' }, 413) }),
  );

  app.post('/v1/states', async (c) => {
    noStore(c);
    if (!registerLimit.take(address(c))) return c.json({ error: 'rate limited' }, 429);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const state = body?.state;
    const provider = body?.provider;
    if (typeof state !== 'string' || !STATE_RE.test(state)) return c.json({ error: 'invalid state' }, 400);
    if (typeof provider !== 'string' || !PROVIDERS.has(provider))
      return c.json({ error: 'invalid provider' }, 400);
    const origin = parseOrigin(body?.origin, allowLocal);
    if (!origin) return c.json({ error: 'invalid origin' }, 400);
    if (
      denied.some((p) => originMatches(origin, p)) ||
      (allowed.length > 0 && !allowed.some((p) => originMatches(origin, p)))
    ) {
      log('warn', 'origin refused', { origin });
      return c.json({ error: 'origin not allowed' }, 403);
    }
    const r = deps.store.add(state, { provider: provider as Provider, origin });
    if (r === 'exists') return c.json({ error: 'state known' }, 409);
    if (r === 'full') {
      log('error', 'relay full', { pending: deps.store.size });
      return c.json({ error: 'relay full, try again later' }, 503);
    }
    log('info', 'flow registered', { provider, origin, state: hashState(state).slice(0, 12) });
    return c.json({}, 201);
  });

  app.get('/oauth/:provider/callback', (c) => {
    noStore(c);
    const provider = c.req.param('provider');
    if (!PROVIDERS.has(provider)) return c.text('not found', 404);
    if (!callbackLimit.take(address(c))) return c.text('rate limited', 429);
    const bad = () =>
      c.text('This sign-in is unknown or has expired. Go back to Plimail and try again.', 400);
    const state = c.req.query('state');
    if (!state || !STATE_RE.test(state)) return bad();
    // Removed first, whatever follows: one use.
    const flow = deps.store.take(state);
    const id = hashState(state).slice(0, 12);
    if (!flow) {
      log('warn', 'callback refused: unknown or expired state', { provider, state: id });
      return bad();
    }
    if (flow.provider !== provider) {
      log('warn', 'callback refused: provider mismatch', { provider, expected: flow.provider, state: id });
      return bad();
    }
    const code = c.req.query('code');
    const error = c.req.query('error');
    const q = new URLSearchParams({ state });
    if (error !== undefined) {
      if (!ERROR_RE.test(error)) return bad();
      q.set('error', error);
    } else if (code !== undefined && CODE_RE.test(code)) {
      q.set('code', code);
    } else return bad();
    log('info', 'callback forwarded', { provider, origin: flow.origin, state: id, ok: error === undefined });
    return c.redirect(`${flow.origin}/oauth/${provider}/callback?${q}`, 302);
  });

  return app;
}
