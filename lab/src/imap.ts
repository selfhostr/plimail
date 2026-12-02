import { ImapFlow } from 'imapflow';
import { lab } from './constants.ts';

export interface ConnectOptions {
  user?: string;
  /** Default: the lab password. */
  password?: string;
  /** Go through Toxiproxy (port 1144) instead of straight to Dovecot (port 1143). */
  proxied?: boolean;
  /** Another Dovecot than the lab's, or a proxy a test created for itself (toxiproxy.createProxy). */
  port?: number;
}

/** A logged-in imapflow session on the lab. The caller closes it. */
export async function connect({
  user = 'u1',
  password = lab.password,
  proxied = false,
  port,
}: ConnectOptions = {}): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: lab.host,
    port: port ?? (proxied ? lab.imapProxied.port : lab.imap.port),
    secure: false,
    doSTARTTLS: false,
    auth: { user, pass: password },
    logger: false,
  });
  // an unhandled 'error' event would take the test process down
  client.on('error', () => {});
  await client.connect();
  return client;
}

/** Number of messages in a folder, as the server reports it. */
export async function messageCount(client: ImapFlow, path: string): Promise<number> {
  const status = await client.status(path, { messages: true });
  if (!status) throw new Error(`STATUS ${path} failed`);
  return status.messages ?? 0;
}
