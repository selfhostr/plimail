import { lab, uniqueName } from '@plimail/lab';
import { ImapFlow } from 'imapflow';

/** The IMAP server the compat suite runs against, from PLIMAIL_COMPAT_* (see COMPAT.md). */
export type CompatServer = {
  /** A label for logs and the report: dovecot, stalwart, cyrus... */
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  /** Implicit TLS. Without it the client still upgrades with STARTTLS when the server offers it. */
  tls: boolean;
  /** The address the account row carries; the login when it already is one. */
  email: string;
};

type Env = Record<string, string | undefined>;

/**
 * Without PLIMAIL_COMPAT_HOST the suite runs against the main lab's Dovecot, under a user of its own.
 * Every other server needs its user created beforehand: lab/compat/compose.yml does it for the matrix.
 */
export function compatServer(env: Env = process.env): CompatServer {
  const host = env.PLIMAIL_COMPAT_HOST;
  if (!host) {
    const user = uniqueName('compat');
    return {
      name: 'dovecot-lab',
      host: lab.host,
      port: lab.imap.port,
      user,
      password: lab.password,
      tls: false,
      email: `${user}@lab.test`,
    };
  }
  const port = Number(env.PLIMAIL_COMPAT_PORT ?? 143);
  if (!Number.isInteger(port) || port <= 0)
    throw new Error(`PLIMAIL_COMPAT_PORT: ${env.PLIMAIL_COMPAT_PORT}`);
  const user = env.PLIMAIL_COMPAT_USER;
  const password = env.PLIMAIL_COMPAT_PASSWORD;
  if (!user || password === undefined)
    throw new Error('PLIMAIL_COMPAT_USER and PLIMAIL_COMPAT_PASSWORD are required');
  return {
    name: env.PLIMAIL_COMPAT_SERVER ?? host,
    host,
    port,
    user,
    password,
    tls: /^(1|true|yes)$/i.test(env.PLIMAIL_COMPAT_TLS ?? ''),
    email: user.includes('@') ? user : `${user}@lab.test`,
  };
}

/**
 * A second session that plays the other mail client, or the test reading the server's truth. Lab servers
 * have self-signed certificates, so a STARTTLS upgrade does not check them.
 */
export async function rawClient(server: CompatServer): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: server.host,
    port: server.port,
    secure: server.tls,
    tls: { rejectUnauthorized: false },
    auth: { user: server.user, pass: server.password },
    logger: false,
  });
  // an unhandled 'error' event would take the test process down
  client.on('error', () => {});
  await client.connect();
  return client;
}
