import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/autoreply.md';

export const AutoreplyParams = z.object({ accountId: z.string() });

/** Where the reply runs: `sieve` on the mail server, `plimail` sent by Plimail itself. */
export const AutoreplyEngine = z.enum(['sieve', 'plimail']);
/** What the user asked for: `auto` takes Sieve when the server can run it, Plimail otherwise. */
export const AutoreplyMode = z.enum(['auto', 'sieve', 'plimail']);
/** `reply`: `Re: ` and the subject of the message answered; `custom`: `subject`. */
export const AutoreplySubjectMode = z.enum(['custom', 'reply']);

/** The settings the page edits. Dates are `YYYY-MM-DD`, whole days in `timeZone`, both inclusive. */
export const AutoreplyInput = z.object({
  enabled: z.boolean(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  timeZone: z.string(),
  subjectMode: AutoreplySubjectMode,
  subject: z.string(),
  bodyText: z.string(),
  bodyHtml: z.string().nullish(),
  intervalDays: z.number(),
  mode: AutoreplyMode.optional(),
});

export const Autoreply = z.object({
  accountId: z.string(),
  enabled: z.boolean(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  timeZone: z.string(),
  subjectMode: AutoreplySubjectMode,
  subject: z.string(),
  bodyText: z.string(),
  bodyHtml: z.string().nullable(),
  intervalDays: z.number().int().min(1).max(30),
  mode: AutoreplyMode,
  /** Where it runs since the last save; null before the first save. */
  engine: AutoreplyEngine.nullable(),
  /** Why `auto` did not take Sieve (e.g. `unavailable`, `other_active`, `html`), null otherwise. */
  engineReason: z.string().nullable(),
  updatedAt: z.string().nullable(),
  /**
   * The reply was turned off here but the mail server could not be reached: its Sieve vacation still answers
   * until Plimail writes it (tried again every 15 minutes). `engineReason` says why.
   */
  sievePending: z.boolean(),
});
export type Autoreply = z.infer<typeof Autoreply>;

const errors = { 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody };

export const autoreplyRoutes = defineRoutes([
  {
    id: 'autoreply.get',
    method: 'GET',
    path: '/api/autoreply/:accountId',
    auth: 'session',
    params: AutoreplyParams,
    responses: { 200: Autoreply, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#autoreplyget`,
  },
  {
    id: 'autoreply.update',
    method: 'PUT',
    path: '/api/autoreply/:accountId',
    auth: 'session',
    params: AutoreplyParams,
    body: AutoreplyInput,
    responses: {
      200: Autoreply,
      ...errors,
      409: ErrorBody,
      429: ErrorBody,
      502: ErrorBody,
      503: ErrorBody,
    },
    spec: `${SPEC}#autoreplyupdate`,
  },
]);
