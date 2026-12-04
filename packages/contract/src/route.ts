import type { z } from 'zod';
import { ErrorBody } from './common.ts';

// Re-exported so existing imports from `route.ts` keep working; the definition lives in `common.ts`.
export { ErrorBody };

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type RouteContract = {
  /** Stable id, `<group>.<name>`, e.g. `mail.listMessages`. */
  id: string;
  method: HttpMethod;
  /** Express-style path, e.g. `/api/mail/messages/:id`. */
  path: string;
  auth: 'none' | 'session';
  params?: z.ZodType;
  query?: z.ZodType;
  /**
   * Request headers the route reads, as an object keyed by header name (`X-Idempotency-Key`). Only what a
   * client chooses to send: authentication and `X-Requested-With` are described once, not per route.
   */
  headers?: z.ZodType;
  body?: z.ZodType;
  /** One schema per documented status code. */
  responses: Partial<Record<number, z.ZodType>>;
  /**
   * Response headers a client may read, per status code, as an object keyed by header name (`ETag`). Only
   * those the server sets on purpose; `Retry-After` on a 429 is described once for every route.
   */
  responseHeaders?: Partial<Record<number, z.ZodObject>>;
  /**
   * The 200 is a `text/event-stream`: each `event:` name with the schema of its `data` (one JSON value).
   * With `json: true` the 200 is the JSON of `responses[200]` unless the request's `Accept` names
   * `text/event-stream`; without it the route always streams and `responses[200]` is the raw text.
   */
  stream?: { events: Record<string, z.ZodType>; json?: boolean };
  /** Where the behaviour is described, e.g. `specs/api/mail-read.md#maillistmessages`. */
  spec: string;
};

export function defineRoutes<const T extends readonly RouteContract[]>(routes: T): T {
  return routes;
}
