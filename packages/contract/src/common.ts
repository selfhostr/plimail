import { z } from 'zod';

/** The error body every route returns on a 4xx or 5xx. */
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
 * `503` of every route that would send mail while sending is switched off on the server
 * (`SMTP_DISABLED`, the shadow run): nothing was sent, no SMTP server was contacted.
 */
export const SmtpDisabledBody = ErrorBody.extend({ code: z.literal('smtp_disabled') });
