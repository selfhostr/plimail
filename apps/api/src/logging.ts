import { type Config, createLogger, type Logger } from '@plimail/core';

const EMAIL = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g;

/** Masks anything that looks like an email address. */
export function scrubEmails(text: string): string {
  return text.replace(EMAIL, '[email]');
}

type ErrorLike = {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  responseCode?: unknown;
  cause?: unknown;
};

function pick(err: ErrorLike, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out.type = typeof err.name === 'string' ? err.name : 'Error';
  out.message = scrubEmails(typeof err.message === 'string' ? err.message : String(err.message ?? ''));
  if (typeof err.code === 'string' || typeof err.code === 'number') out.code = err.code;
  if (typeof err.responseCode === 'number') out.responseCode = err.responseCode;
  if (depth > 0 && err.cause && typeof err.cause === 'object') out.cause = pick(err.cause, depth - 1);
  return out;
}

/**
 * Error serializer for the `err` key. The stock pino one copies every own property, so a nodemailer
 * error leaks `response`, `rejected`, `command` and the envelope (recipient addresses) into the logs.
 * This keeps name, message, code, responseCode and the cause chain, with addresses masked, and no stack.
 */
export function safeErrorSerializer(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  return pick(value as ErrorLike, 2);
}

/** The root logger of the API: the core logger plus the safe `err` serializer on every child. */
export function createApiLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: { write(s: string): void },
): Logger {
  return createLogger(config, destination).child({}, { serializers: { err: safeErrorSerializer } });
}
