import type { RefusalReason } from '@plimail/contract';

/**
 * The ref no longer names the message: another Message-ID at the UID, nothing to prove it, or a folder
 * renumbered since the ref was read. The API recognises it by `name` and `code`.
 */
export class MessageMismatchError extends Error {
  override name = 'MessageMismatchError';
  readonly code: RefusalReason;
  constructor(code: RefusalReason, message: string) {
    super(message);
    this.code = code;
  }
}

/** Nothing at that UID, or no such folder or account. The API recognises it by `name` and `code`. */
export class NotFoundError extends Error {
  override name = 'NotFoundError';
  readonly code = 'gone';
}
