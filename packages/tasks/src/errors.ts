import { CaldavError } from '@plimail/calendar';

/**
 * A write or delete refused because the task on the server is not the version it was made from
 * (412), or a create refused because an object already exists at that URL. Nothing was changed:
 * the caller syncs again and decides, it never retries without the precondition.
 */
export class TaskConflictError extends CaldavError {
  readonly url: string;
  /** The etag the write was conditioned on, or null for a create. */
  readonly expectedEtag: string | null;
  constructor(url: string, expectedEtag: string | null, options?: ErrorOptions) {
    super(
      expectedEtag
        ? `The task at ${url} changed on the server since it was read; it was not overwritten`
        : `An object already exists at ${url}; it was not overwritten`,
      { status: 412, conflict: true },
      options,
    );
    this.name = 'TaskConflictError';
    this.url = url;
    this.expectedEtag = expectedEtag;
  }
}
