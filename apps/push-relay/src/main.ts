import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createRelay, type Log } from './app.ts';
import { clientAddress } from './clientAddress.ts';
import { relayConfigFromEnv } from './config.ts';
import { ApnsProvider } from './providers/apns.ts';
import { FcmProvider } from './providers/fcm.ts';
import { RegistrationStore } from './store.ts';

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

const store = new RegistrationStore(config.dbPath);
const apns = config.apns ? new ApnsProvider(config.apns) : null;
const providers = { ...(apns ? { apns } : {}), ...(config.fcm ? { fcm: new FcmProvider(config.fcm) } : {}) };

const app = createRelay({
  store,
  providers,
  publicUrl: config.publicUrl,
  instances: config.instances,
  ...(config.registrationTtlMs !== undefined ? { registrationTtlMs: config.registrationTtlMs } : {}),
  ...(config.maxRegistrations !== undefined ? { maxRegistrations: config.maxRegistrations } : {}),
  log,
  clientAddress: (c) =>
    clientAddress({
      forwardedFor: c.req.header('x-forwarded-for'),
      remote: getConnInfo(c).remote.address,
      trustProxy: config.trustProxy,
    }),
});

const server = serve({ fetch: app.fetch, port: config.port }, () =>
  log('info', 'push relay listening', {
    port: config.port,
    url: config.publicUrl,
    platforms: Object.keys(providers),
    instances: config.instances.size,
  }),
);

const stop = () => {
  server.close();
  apns?.close();
  store.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
