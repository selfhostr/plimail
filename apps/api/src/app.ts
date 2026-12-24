import { Hono } from 'hono';
import { sessionOrBearer } from './auth/bearer.ts';
import { warnOnExposedProxyTrust } from './clientAddress.ts';
import { mountDav } from './dav/index.ts';
import type { AppDeps, AppEnv } from './env.ts';
import {
  BOT_API,
  bodyLimits,
  corsMiddleware,
  csrfGuard,
  errorHandler,
  notFound,
  requestIsSecure,
  screenLockGate,
  securityHeaders,
} from './middleware.ts';
import { logAuthRefusals, refusalLog } from './refusalLog.ts';
import { type CreateApiOptions, createApi, type RouteModule } from './route.ts';
import { routeModules } from './routes/index.ts';
import { Session, SessionsReplacing, sessionMiddleware } from './session.ts';
import { mountStatic } from './static.ts';

export type CreateAppOptions = CreateApiOptions & {
  /** Domains to mount; default: every module of routes/index.ts. */
  routes?: RouteModule[];
  /** Directory of the built frontend; `false` serves none (tests). */
  staticDir?: string | false;
  now?: () => number;
};

/** The HTTP app: `/api` behind the request chain of specs/api/auth.md, then the frontend. */
export function createApp(deps: AppDeps, opts: CreateAppOptions = {}): Hono<AppEnv> {
  const { config } = deps;
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
  });
  app.use('*', warnOnExposedProxyTrust(deps.log, config.trustProxyHops));
  app.use('*', corsMiddleware(config.corsOrigin));
  app.use('*', securityHeaders(config.trustProxy, config.appUrl, config.livekit?.publicUrl ?? null));
  // `/oauth/*` is outside `/api` but is a session route like the rest (oauth.result, the provider sign-ins).
  deps.sessionsReplacing ??= new SessionsReplacing();
  const sessionMw = sessionMiddleware({
    replacing: deps.sessionsReplacing,
    store: deps.sessions,
    secret: config.sessionSecret,
    isSecure: (c) => requestIsSecure(c, config.trustProxy),
    now: opts.now,
  });
  // Native push registrations: a phone that is refused anywhere in the chain never gets a push and shows
  // nothing, so every answer on these routes is logged (method, path, status; never the body).
  app.use('/api/push/*', async (c, next) => {
    await next();
    const level = c.res.status >= 400 ? 'warn' : 'info';
    deps.log[level](
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        bearer: !!c.req.header('authorization'),
      },
      'push route',
    );
  });
  // QR sign-in and device login: every refusal is logged, wherever in the chain it is decided.
  const refusals = refusalLog(deps.log);
  app.use('/api/auth/*', logAuthRefusals(refusals));
  // `/api` also takes a device token (`Authorization: Bearer`, the native apps) in place of the cookie.
  const bearer = sessionOrBearer(sessionMw);
  // The bots' own API (`/api/bot/*`) reads no cookie and no session: its routes check their bearer token themselves.
  // An empty session stands in, so the rest of the chain finds one; it is never stored and sends no cookie.
  app.use('/api/*', (c, next) => {
    if (!BOT_API.test(c.req.path)) return bearer(c, next);
    c.set('session', new Session(null, {}));
    return next();
  });
  app.use('/oauth/*', sessionMw);
  app.use('/api/*', bodyLimits(deps.config.chatAttachmentMaxBytes));
  // CSRF and the screen lock hold `/api` only, as in the old chain: `/oauth/*` (V1.1-empty today) is reached
  // by browser navigations and by the front's raw fetch of the device flow, which sends no X-Requested-With.
  app.use('/api/*', csrfGuard(refusals));
  app.use('/api/*', screenLockGate);

  const api = createApi(app, deps, opts);
  for (const register of opts.routes ?? routeModules) register(api);
  // CardDAV speaks WebDAV (its own methods, XML, Basic auth), so it sits beside /api, not in it.
  mountDav(app);

  if (opts.staticDir !== false) mountStatic(app, opts.staticDir);
  app.notFound(notFound);
  app.onError(errorHandler(deps.log));
  return app;
}
