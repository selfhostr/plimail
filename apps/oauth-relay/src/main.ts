import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createRelay, type Log } from './app.ts';
import { clientAddress } from './clientAddress.ts';
import { relayConfigFromEnv } from './config.ts';
import { StateStore } from './store.ts';

const log: Log = (level, msg, fields) =>
  console[level === 'info' ? 'log' : level](
    JSON.stringify({ level, time: new Date().toISOString(), msg, ...fields }),
  );

let config: ReturnType<typeof relayConfigFromEnv>;
try {
  config = relayConfigFromEnv(process.env);
} catch (err) {
  log('error', (err as Error).message);
  process.exit(1);
}

const app = createRelay({
  store: new StateStore(config.maxPending),
  allowedOrigins: config.allowedOrigins,
  deniedOrigins: config.deniedOrigins,
  allowLocal: config.allowLocal,
  log,
  clientAddress: (c) =>
    clientAddress({
      forwardedFor: c.req.header('x-forwarded-for'),
      remote: getConnInfo(c).remote.address,
      trustProxy: config.trustProxy,
    }),
});

const server = serve({ fetch: app.fetch, port: config.port }, () =>
  log('info', 'oauth relay listening', { port: config.port }),
);
const stop = () => {
  server.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
