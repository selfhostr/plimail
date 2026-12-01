/** Shared types of the old/new differential. */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** One WebSocket frame of a normalized recording (`dir`: `send` or `receive`). */
export type Frame = { dir: string; data: Json };

/** One request of a normalized recording, as `@plimail/e2e-har`'s normalizer writes it. */
export type Entry = {
  method: string;
  /** Path and sorted query, ids as placeholders (`/api/mail/messages/<uuid:3>/body`), or `ws://{BASE}/ws`. */
  url: string;
  status: number;
  requestBody?: Json;
  responseBody?: Json;
  responseType?: string;
  frames?: Frame[];
};

/**
 * Where a difference comes from: the HAR journey, the contract differential, WebSocket frames, or
 * the render differential (`pnpm diff:render`).
 */
export type Source = 'har' | 'contract' | 'ws' | 'render';

export type Kind =
  /** The two backends answered with different statuses (bodies are then not compared). */
  | 'status'
  | 'content-type'
  /** A call (or a WebSocket event type) the old backend saw and the new one did not. */
  | 'missing-call'
  /** A call (or a WebSocket event type) only the new backend saw. */
  | 'extra-call'
  /** A key the old backend sends (not null) that the new one leaves out. */
  | 'missing-key'
  /** A key only the new backend sends (not null). */
  | 'extra-key'
  /** `null` on one side, no key at all on the other. */
  | 'null-vs-absent'
  /** Different JSON types (`null` is a type: `null` vs `"x"` is a type difference). */
  | 'type'
  /** Same type, different value, after volatile values became placeholders. */
  | 'value'
  /** Arrays of different lengths (the common elements are still compared). */
  | 'length'
  /** An element of an array paired by id (Message-ID) that only the old backend has. */
  | 'missing-item'
  /** An element of an array paired by id that only the new backend has. */
  | 'extra-item'
  /** Common elements of an array paired by id come in another order and their sort keys differ. */
  | 'order';

/** `undefined` (absent) is kept apart from `null`; reports print it as `(absent)`. */
export type Value = Json | undefined;

export type Difference = {
  source: Source;
  /** Route key: `GET /api/mail/messages/:id/body`, `GET /api/contacts?limit&offset`, `WS receive sync_complete`. */
  key: string;
  /** Contract route id when the path matches one (`mail.getBody`). */
  routeId?: string;
  /** Contract differential: the case title (`auth.login [wrong password]`). */
  case?: string;
  /** `status`, `response.accounts[].category`, `request.query.limit`, `frame.folders[].path`. */
  path: string;
  kind: Kind;
  legacy?: Value;
  new?: Value;
  /** Set by the allowlist: the reason of the rule that explains it. */
  explainedBy?: string;
};
