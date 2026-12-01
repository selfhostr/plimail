// What `call()` throws. One class per case the app treats differently, each with a `kind` to switch on.

export type ApiErrorKind =
  | 'auth'
  | 'csrf'
  | 'locked'
  | 'validation'
  | 'server'
  | 'http'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'contract';

export class ApiError extends Error {
  readonly kind: ApiErrorKind = 'http';
  readonly routeId: string;
  constructor(routeId: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.routeId = routeId;
  }
}

/** The server answered with an error status. `error` and `code` come from the contract's `ErrorBody`. */
export class HttpError extends ApiError {
  override readonly kind: ApiErrorKind = 'http';
  readonly status: number;
  readonly body: unknown;
  readonly error: string | null;
  readonly code: string | null;
  constructor(routeId: string, status: number, body: unknown) {
    const error = stringField(body, 'error');
    super(routeId, `${routeId}: ${status}${error ? ` ${error}` : ''}`);
    this.status = status;
    this.body = body;
    this.error = error;
    this.code = stringField(body, 'code');
  }
}

/** 401: no session, or it expired. The app asks to sign in again without dropping open work. */
export class AuthError extends HttpError {
  override readonly kind = 'auth';
}

/** 403 for a missing `X-Requested-With`: a client bug, never a user error. */
export class CsrfError extends HttpError {
  override readonly kind = 'csrf';
}

/** 423: the session is locked (screen lock). */
export class LockedError extends HttpError {
  override readonly kind = 'locked';
}

/** 400 or 422: the server refused the input. */
export class ValidationError extends HttpError {
  override readonly kind = 'validation';
}

/** 5xx. */
export class ServerError extends HttpError {
  override readonly kind = 'server';
}

/** The request never got an answer: offline, DNS, connection reset, unreadable body. */
export class NetworkError extends ApiError {
  override readonly kind: ApiErrorKind = 'network';
}

/** No answer within the timeout. A write may or may not have reached the server. */
export class TimeoutError extends NetworkError {
  override readonly kind = 'timeout';
}

/** The caller aborted (its `signal`). */
export class AbortedError extends ApiError {
  override readonly kind = 'aborted';
}

/**
 * The answer does not match the route's schema: front and back have drifted. Loud on purpose, a list
 * that silently drops a field is the failure we want to see.
 */
export class ContractError extends ApiError {
  override readonly kind = 'contract';
  readonly status: number;
  readonly body: unknown;
  readonly issues: readonly unknown[];
  constructor(
    routeId: string,
    status: number,
    body: unknown,
    reason: string,
    issues: readonly unknown[] = [],
  ) {
    super(routeId, `${routeId}: answer ${status} does not match the contract: ${reason}`);
    this.status = status;
    this.body = body;
    this.issues = issues;
  }
}

const CSRF_MESSAGE = /x-requested-with/i;

/** The error for an error status, from the status and the body the server sent. */
export function httpError(routeId: string, status: number, body: unknown): HttpError {
  if (status === 401) return new AuthError(routeId, status, body);
  if (status === 423) return new LockedError(routeId, status, body);
  if (status === 403 && CSRF_MESSAGE.test(stringField(body, 'error') ?? '')) {
    return new CsrfError(routeId, status, body);
  }
  if (status === 400 || status === 422) return new ValidationError(routeId, status, body);
  if (status >= 500) return new ServerError(routeId, status, body);
  return new HttpError(routeId, status, body);
}

function stringField(body: unknown, key: string): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}
