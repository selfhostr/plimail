export type CarddavErrorFlags = {
  status?: number;
  notFound?: boolean;
  tooLarge?: boolean;
  /** The URL on another origin the server pointed to. */
  otherOrigin?: string;
  /**
   * The `code` of the transport error this one wraps, e.g. `carddav_read_only` when the transport refused a
   * write verb, so the caller can tell a refusal from a network failure.
   */
  code?: string;
};

/** Every failure of a CardDAV exchange. */
export class CarddavError extends Error {
  readonly status?: number;
  readonly notFound: boolean;
  readonly tooLarge: boolean;
  readonly otherOrigin?: string;
  readonly code?: string;
  constructor(message: string, flags: CarddavErrorFlags = {}, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CarddavError';
    this.status = flags.status;
    this.notFound = flags.notFound ?? false;
    this.tooLarge = flags.tooLarge ?? false;
    this.otherOrigin = flags.otherOrigin;
    if (flags.code !== undefined) this.code = flags.code;
  }
}

/**
 * A write or delete refused because the card on the server is not the version it was made from
 * (412), or a create refused because a card already exists at that URL. Nothing was changed: the
 * caller syncs again and decides, it never retries without the precondition.
 */
export class CarddavConflictError extends CarddavError {
  readonly url: string;
  /** The etag the write was conditioned on, or null for a create. */
  readonly expectedEtag: string | null;
  constructor(url: string, expectedEtag: string | null) {
    super(
      expectedEtag
        ? `The card at ${url} changed on the server since it was read; it was not overwritten`
        : `A card already exists at ${url}; it was not overwritten`,
      { status: 412 },
    );
    this.name = 'CarddavConflictError';
    this.url = url;
    this.expectedEtag = expectedEtag;
  }
}

/** Thrown by a transport that stopped reading an answer at `limit` bytes. */
export class ResponseTooLargeError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(`Response exceeds ${limit} bytes`);
    this.name = 'ResponseTooLargeError';
    this.limit = limit;
  }
}
