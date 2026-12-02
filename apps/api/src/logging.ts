// The API's root logger. Core's logger already redacts secret and address fields by name (password, token,
// to, cc, *.response, *.rejected...) and keeps only what explains an error under `err`. What it does not do,
// and the API needs because nodemailer and SMTP servers write recipients into their text: mask addresses
// inside the message, the stack and the server's reply. So the API serializes `err` with the same fields as
// core, plus nodemailer's `responseCode`, every text masked.
import { type Config, createLogger, type Logger } from '@plimail/core';

const EMAIL = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g;

/** Masks anything that looks like an email address. */
export function scrubEmails(text: string): string {
  return text.replace(EMAIL, '[email]');
}

const MAX_DEPTH = 3;
const TEXT_KEYS = ['message', 'stack', 'responseText'] as const;
const CODE_KEYS = ['code', 'responseCode', 'serverResponseCode'] as const;

function pick(value: object, depth: number): Record<string, unknown> {
  const e = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const name = value instanceof Error ? value.name : e.name;
  out.name = typeof name === 'string' ? name : 'Error';
  for (const key of TEXT_KEYS) {
    const v = e[key];
    if (typeof v === 'string') out[key] = scrubEmails(v);
  }
  for (const key of CODE_KEYS) {
    const v = e[key];
    if (typeof v === 'string' || typeof v === 'number') out[key] = typeof v === 'string' ? scrubEmails(v) : v;
  }
  if (depth < MAX_DEPTH) {
    if (e.cause !== undefined) out.cause = safeErrorSerializer(e.cause, depth + 1);
    if (Array.isArray(e.errors)) {
      out.errors = e.errors.slice(0, 10).map((x) => safeErrorSerializer(x, depth + 1));
    }
  }
  return out;
}

/**
 * Error serializer for the `err` key: core's fields (name, message, code, stack, imapflow's responseText and
 * serverResponseCode, cause, AggregateError errors) and nodemailer's responseCode, with addresses masked in
 * every text. Nothing else an error carries (response, rejected, command, envelope) is written.
 */
export function safeErrorSerializer(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubEmails(value);
  if (value === null || typeof value !== 'object') return value;
  return pick(value, depth);
}

/** The root logger of the API: the core logger, its `err` serializer masking addresses on every child. */
export function createApiLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: { write(s: string): void },
): Logger {
  return createLogger(config, destination).child({}, { serializers: { err: (e) => safeErrorSerializer(e) } });
}
