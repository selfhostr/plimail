import { z } from 'zod';

/** The error body every route returns on a 4xx or 5xx. */
/** The palette index of a user's avatar colour (`@plimail/tokens`); absent from a server before 0089. */
export const AvatarColor = z.number().int().optional();

export const ErrorBody = z.object({ error: z.string() });

/** An error the frontend tells apart by its `code` (`err.code` in `utils/api.js`). */
export const CodedErrorBody = ErrorBody.extend({ code: z.string() });

/** `{ ok: true }`, the answer of most writes. */
export const OkBody = z.object({ ok: z.literal(true) });

/** A response with no body at all (204, 304, errors sent with `res.status(n).end()`). */
export const NoBody = z.undefined();

/** A binary response (attachment, ZIP, .eml, image). */
export const BinaryBody = z.instanceof(Uint8Array);

/**
 * `503` any signed-in route may answer, with `Retry-After`: the user's own slow requests, or everybody's, hold every
 * database connection. Nothing is wrong with the request. A read can be sent again as it is; a write may have been
 * done in part, so the user decides. Told from the other 503s by its `code`.
 */
export const ServerBusyBody = ErrorBody.extend({ code: z.literal('server_busy') });

/**
 * `503` of every route that would send mail while sending is switched off on the server
 * (`SMTP_DISABLED`, the shadow run): nothing was sent, no SMTP server was contacted.
 */
export const SmtpDisabledBody = ErrorBody.extend({ code: z.literal('smtp_disabled') });

/**
 * `503` of every route that would write to a remote calendar server while calendar writes are switched
 * off (`CALDAV_READ_ONLY`, the shadow run): nothing was sent, nothing was written locally either.
 */
export const CaldavReadOnlyBody = ErrorBody.extend({ code: z.literal('caldav_read_only') });

// Headers (RouteContract `headers` and `responseHeaders`). Not exported under a type-like name on purpose:
// they are expanded into per-header parameters, never models.

const etag = z
  .string()
  .meta({ description: 'Opaque validator of the bytes, to send back in `If-None-Match`.' });

/** A cacheable download: its `ETag` (also on the 304). */
export const etagHeader = z.object({ ETag: etag });

/** A conditional GET: `If-None-Match` naming the ETag answers 304 with no body. */
export const conditionalHeaders = z.object({
  'If-None-Match': z
    .string()
    .optional()
    .meta({ description: 'An `ETag` received before: 304 when unchanged.' }),
});

/** A conditional GET that also takes one byte range (attachments). */
export const rangeHeaders = conditionalHeaders.extend({
  Range: z
    .string()
    .optional()
    .meta({ description: 'One `bytes=first-last` range (resuming a download): the answer is a 206.' }),
  'If-Range': z
    .string()
    .optional()
    .meta({ description: 'The `ETag` the range belongs to: a different one gets the whole file (200).' }),
});

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NO_CONTROL = /^[^\x00-\x1f\x7f]*$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NO_CONTROL_BUT_LF = /^[^\x00-\x09\x0b-\x1f\x7f]*$/;

/**
 * A one-line text input: any control character (`\x00`-`\x1f`, `\x7f`) is refused with a 400, so none
 * reaches a vCard, an iCalendar object or Postgres (which refuses NUL).
 */
export const lineText = (max: number) =>
  z.string().trim().max(max).regex(NO_CONTROL, 'must not contain control characters');

/** A multi-line text input: CRLF becomes LF, and LF is the only control character let through. */
export const multilineText = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.replace(/\r\n/g, '\n'))
    .pipe(z.string().regex(NO_CONTROL_BUT_LF, 'must not contain control characters other than line breaks'));

/**
 * A paging number of the query string (`limit`, `offset`). The server reads it from the text as it always
 * did (`parseInt`, a repeated key arrives as an array and passes), so the validation is unchanged; the
 * OpenAPI document (scripts/openapi.ts) shows it as a plain integer, which is what a client sends and what
 * the Swift and Kotlin generators need instead of a string-or-array type.
 */
export const queryInt = <T extends z.ZodType>(schema: T) =>
  schema.meta({
    override: ({ jsonSchema }: { jsonSchema: Record<string, unknown> }) => {
      for (const key of Object.keys(jsonSchema)) delete jsonSchema[key];
      jsonSchema.type = 'integer';
    },
  });

/** The header of a creation's key: the one of a send (`SendHeaders`), under the rules of specs/api/calendar.md#create-keys. */
export const CREATE_KEY_HEADER = 'X-Idempotency-Key';

/** What `calendar.createEvent`, `contacts.create` and `addressBooks.createContact` read (`MeUser.createKeys`). */
export const CreateHeaders = z.object({
  [CREATE_KEY_HEADER]: z
    .uuid()
    .optional()
    .meta({
      description:
        'One UUID per item to create, made by the app and reused on every retry, scoped to the user: the item is made ' +
        'once, and the retry gets it. 409 `busy` while another try runs, `create_changed` (with the `id`) when it was ' +
        'made with another content, `create_gone` when it was deleted since. Only a server whose `auth.me` says ' +
        '`createKeys` reads it.',
    }),
});

/**
 * The 409 of a creation. With a key (`CreateHeaders`), `code` is `busy`, `create_changed` or `create_gone`; `id` is the
 * item that `create_changed` found, to be updated.
 */
export const CreateRefusedBody = ErrorBody.extend({
  code: z.string().optional(),
  id: z.string().optional(),
});

/** Where something notifies its user: `computer` is a browser, `phone` a native app, `none` nowhere. */
export const NotificationPlaces = z.enum(['all', 'computer', 'phone', 'none']);
export type NotificationPlaces = z.infer<typeof NotificationPlaces>;
