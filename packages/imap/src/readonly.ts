import type { ImapFlow } from 'imapflow';
import type { WithClient } from './status/index.ts';

/** Thrown, before anything reaches the server, when read-only mode meets a command that would change mail. */
export class ReadOnlyError extends Error {
  readonly method: string;
  constructor(method: string) {
    super(`IMAP read-only mode: ${method} refused`);
    this.name = 'ReadOnlyError';
    this.method = method;
  }
}

// An allowlist, not a denylist: a method imapflow adds later (or raw `exec`) stays refused until reviewed here.
const ALLOWED = new Set([
  'connect',
  'logout',
  'close',
  'noop',
  'idle',
  'list',
  'listTree',
  'status',
  'mailboxOpen',
  'mailboxClose',
  'getMailboxLock',
  'search',
  'fetch',
  'fetchAll',
  'fetchOne',
  'download',
  'downloadMany',
  'getQuota',
  'getLogger',
  'isLogLevelEnabled',
  'on',
  'once',
  'off',
  'addListener',
  'removeListener',
  'prependListener',
  'prependOnceListener',
  'emit',
  'unbind',
]);

type Options = { readOnly?: boolean } & Record<string, unknown>;

/** Wrap one client so every mutating command is refused and mailboxes are opened with EXAMINE. */
export function readOnlyClient(client: ImapFlow): ImapFlow {
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      const fn = value as (...args: unknown[]) => unknown;
      if (!ALLOWED.has(prop)) return async () => Promise.reject(new ReadOnlyError(prop));
      if (prop === 'mailboxOpen' || prop === 'getMailboxLock') {
        return (path: unknown, options?: Options) => fn.call(target, path, { ...options, readOnly: true });
      }
      return fn.bind(target);
    },
  });
}

/** Wrap a `WithClient` so the client it hands out cannot change a mailbox. Used for the shadow run (IMAP_READ_ONLY=1). */
export function readOnlyWithClient(withClient: WithClient): WithClient {
  return (accountId, fn) => withClient(accountId, (client) => fn(readOnlyClient(client)));
}
