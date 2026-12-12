// Every failure of the client is one of these classes, so a caller can tell "come back later" from
// "this account is misconfigured" from "the server broke the protocol" without reading messages.
// Messages never carry a credential nor a response body.

/** The prefix of the request-level error types of RFC 8620 §3.6.1. */
export const JMAP_ERROR_PREFIX = 'urn:ietf:params:jmap:error:';

export class JmapError extends Error {
  override name = 'JmapError';
}

/** The connection itself: refused host, plain HTTP not allowed, timeout, network, body over its cap. */
export class JmapTransportError extends JmapError {
  override name = 'JmapTransportError';
  readonly reason: 'blocked' | 'protocol' | 'timeout' | 'network' | 'too_large';

  constructor(reason: JmapTransportError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

/** 401: the credentials were refused. Never retried. */
export class JmapAuthError extends JmapError {
  override name = 'JmapAuthError';
  readonly status: number;

  constructor(status: number) {
    super(`JMAP: authentication refused (HTTP ${status})`);
    this.status = status;
  }
}

/** An HTTP status the client does not handle otherwise (403, 5xx, a redirect it will not follow...). */
export class JmapHttpError extends JmapError {
  override name = 'JmapHttpError';
  readonly status: number;
  /** From `Retry-After`, when the server sent one (503). */
  readonly retryAfterMs: number | null;

  constructor(status: number, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** 429 still answered after the client's own bounded retries. */
export class JmapRateLimitError extends JmapError {
  override name = 'JmapRateLimitError';
  readonly retryAfterMs: number | null;

  constructor(retryAfterMs: number | null) {
    super('JMAP: rate limited (HTTP 429)');
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * A request-level error (RFC 8620 §3.6.1): the whole request was refused, no method ran. `type` is the
 * short name (`unknownCapability`, `notJSON`, `notRequest`, `limit`) of a `urn:ietf:params:jmap:error:*`
 * problem, or the problem's own type when the server used another one.
 */
export class JmapRequestError extends JmapError {
  override name = 'JmapRequestError';
  readonly type: string;
  readonly status: number;
  /** For `limit`: which limit of the session was exceeded. */
  readonly limit: string | null;

  constructor(type: string, status: number, limit: string | null = null) {
    super(`JMAP request refused: ${type}${limit ? ` (${limit})` : ''}`);
    this.type = type;
    this.status = status;
    this.limit = limit;
  }
}

/** A method answered `error` (RFC 8620 §3.6.2): `serverFail`, `cannotCalculateChanges`, `accountNotFound`... */
export class JmapMethodError extends JmapError {
  override name = 'JmapMethodError';
  readonly type: string;
  readonly method: string;
  readonly callId: string;
  readonly description: string | null;

  constructor(type: string, method: string, callId: string, description: string | null = null) {
    super(`JMAP ${method} failed: ${type}`);
    this.type = type;
    this.method = method;
    this.callId = callId;
    this.description = description;
  }
}

/** Refused before sending: the request would exceed a limit the session announces. */
export class JmapLimitError extends JmapError {
  override name = 'JmapLimitError';
  readonly limit: string;
  readonly max: number;
  readonly actual: number;

  constructor(limit: string, max: number, actual: number) {
    super(`JMAP: ${limit} is ${max}, the request needs ${actual}`);
    this.limit = limit;
    this.max = max;
    this.actual = actual;
  }
}

/** The server does not have a capability the request needs (`urn:ietf:params:jmap:mail`...). */
export class JmapCapabilityError extends JmapError {
  override name = 'JmapCapabilityError';
  readonly capability: string;

  constructor(capability: string) {
    super(`JMAP: the server does not offer ${capability}`);
    this.capability = capability;
  }
}

/** The server answered something that is not JMAP: bad JSON, a session without its fields, unknown call ids. */
export class JmapProtocolError extends JmapError {
  override name = 'JmapProtocolError';
}

/** A download answered 404: no such blob (any more). */
export class JmapNotFoundError extends JmapError {
  override name = 'JmapNotFoundError';
}

/** No JMAP session found for an address: every place discovery looks at failed. */
export class JmapDiscoveryError extends JmapError {
  override name = 'JmapDiscoveryError';
}
