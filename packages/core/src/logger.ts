import { type Logger, pino } from 'pino';
import type { Config } from './config.ts';

export type { Logger };

/** Fields that carry a secret or a mail address, wherever a log call puts them (top level or one level down). */
const SENSITIVE = [
  'password',
  'pass',
  'auth_pass',
  'smtp_auth_pass',
  'token',
  'access_token',
  'refresh_token',
  'clientSecret',
  'client_secret',
  'authorization',
  'cookie',
  // none is logged today: defence in depth for a config object or a key handed to a log call by mistake
  'secret',
  'key',
  'encryptionKey',
  'encryptionKeyPrevious',
  'sessionSecret',
  'email',
  'to',
  'cc',
  'bcc',
];

export const REDACTED_PATHS: readonly string[] = [
  ...SENSITIVE.flatMap((k) => [k, `*.${k}`]),
  // nodemailer errors: the server's answer and the refused recipients, both of which name addresses
  '*.response',
  '*.rejected',
  '*.headers.authorization',
  '*.headers.cookie',
  '*.headers["set-cookie"]',
];

const MAX_ERR_DEPTH = 3;

// Bounded everywhere (RFC 5321: 64 for the local part, 63 per label) and with '@' excluded from the local
// part, so a long run of address characters costs a bounded number of steps per start position instead of a
// scan to the end of the text (quadratic on `a`.repeat(100_000)). The domain needs a dot and an alphabetic
// TLD, which keeps `@scope/pkg` and `name@1.2.3_x` (pnpm paths in stacks) out of it.
const ADDRESS = /[^\s<>"'(),;:@]{1,64}@((?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24})/g;
// `pkg@1.2.3-beta.foo` still fits the domain shape; no real domain starts with three numeric labels.
const SEMVER_HEAD = /^\d+\.\d+\.\d+/;

/** Masks anything that looks like an address, whole, like `redact` does for the fields it knows by name. */
export function maskAddresses(text: string): string {
  return text.replace(ADDRESS, (m, domain: string) => (SEMVER_HEAD.test(domain) ? m : '[redacted]'));
}

/**
 * Keeps what explains an error and nothing it happens to carry: a client library's error can hold the
 * command it sent (credentials included), the server's whole answer or the recipients. `responseText` and
 * `serverResponseCode` stay because imapflow puts the server's reason there and not in `message`; `cause`
 * and `errors` (AggregateError) are kept, filtered the same way. nodemailer's `responseCode` stays too. Every
 * text is masked of addresses, since SMTP and IMAP servers and nodemailer write recipients into them.
 */
export function serializeErr(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return maskAddresses(value);
  if (value === null || typeof value !== 'object') return value;
  const e = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const name = value instanceof Error ? value.name : e.name;
  if (typeof name === 'string') out.name = maskAddresses(name);
  for (const key of [
    'message',
    'code',
    'stack',
    'responseText',
    'serverResponseCode',
    'responseCode',
  ] as const) {
    const v = e[key];
    if (typeof v === 'string') out[key] = maskAddresses(v);
    else if (typeof v === 'number') out[key] = v;
  }
  if (depth < MAX_ERR_DEPTH) {
    if (e.cause !== undefined) out.cause = serializeErr(e.cause, depth + 1);
    if (Array.isArray(e.errors)) out.errors = e.errors.slice(0, 10).map((x) => serializeErr(x, depth + 1));
  }
  return out;
}

export function createLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: { write(s: string): void },
): Logger {
  const options = {
    level: config.logLevel,
    base: { service: 'plimail' },
    // Plain-text level names keep the JSON greppable.
    formatters: { level: (label: string) => ({ level: label }) },
    redact: { paths: [...REDACTED_PATHS], censor: '[redacted]' },
    serializers: { err: (e: unknown) => serializeErr(e) },
  };
  return destination ? pino(options, destination) : pino(options);
}
