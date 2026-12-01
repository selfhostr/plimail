import { Hono } from 'hono';
import type { AppDeps, AppEnv } from './env.ts';
import {
  bodyLimits,
  corsMiddleware,
  csrfGuard,
  errorHandler,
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
  app.use('*', corsMiddleware(config.corsOrigin));
  app.use('*', securityHeaders(config.trustProxy));
  // `/oauth/*` is outside `/api` but is a session route like the rest (oauth.result, the provider sign-ins).
  const sessionMw = sessionMiddleware({
    store: deps.sessions,
    secret: config.sessionSecret,
    isSecure: (c) => requestIsSecure(c, config.trustProxy),
    now: opts.now,
  });
  app.use('/api/*', sessionMw);
  app.use('/oauth/*', sessionMw);
  app.use('/api/*', bodyLimits());
  app.use('/api/*', csrfGuard);
  app.use('/oauth/*', csrfGuard);
  app.use('/api/*', screenLockGate);
  app.use('/oauth/*', screenLockGate);

  const api = createApi(app, deps, opts);
  for (const register of opts.routes ?? routeModules) register(api);

  if (opts.staticDir !== false) mountStatic(app, opts.staticDir);
  app.notFound(notFound);
  app.onError(errorHandler(deps.log));
  return app;
}
