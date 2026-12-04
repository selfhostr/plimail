import { Hono } from 'hono';
import { sessionOrBearer } from './auth/bearer.ts';
import { warnOnExposedProxyTrust } from './clientAddress.ts';
import { mountDav } from './dav/index.ts';
import type { AppDeps, AppEnv } from './env.ts';
import {
  bodyLimits,
  corsMiddleware,
  csrfGuard,
  errorHandler,
  expectedUserGuard,
  notFound,
  requestIsSecure,
  screenLockGate,
  securityHeaders,
} from './middleware.ts';
import { type CreateApiOptions, createApi, type RouteModule } from './route.ts';
import { routeModules } from './routes/index.ts';
import { sessionMiddleware } from './session.ts';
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
  app.use('*', securityHeaders(config.trustProxy, config.appUrl));
  // `/oauth/*` is outside `/api` but is a session route like the rest (oauth.result, the provider sign-ins).
  const sessionMw = sessionMiddleware({
    store: deps.sessions,
    secret: config.sessionSecret,
    isSecure: (c) => requestIsSecure(c, config.trustProxy),
    now: opts.now,
  });
  // `/api` also takes a device token (`Authorization: Bearer`, the native apps) in place of the cookie.
  app.use('/api/*', sessionOrBearer(sessionMw));
  app.use('/oauth/*', sessionMw);
  app.use('/api/*', bodyLimits());
  // CSRF and the screen lock hold `/api` only, as in the old chain: `/oauth/*` (V1.1-empty today) is reached
  // by browser navigations and by the front's raw fetch of the device flow, which sends no X-Requested-With.
  app.use('/api/*', csrfGuard);
  app.use('/api/*', expectedUserGuard);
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
