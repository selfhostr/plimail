// Labels: free-form tags a user puts on mail, carried by IMAP keywords on the server.
// Behaviour: specs/api/labels.md. Mounted at /api/labels; every route needs a session.
import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/labels.md';

/** Longest name of a label, in characters. */
export const MAX_MAIL_LABEL_NAME = 50;
/** Labels a user may have: the list is read in full by every client. */
export const MAX_MAIL_LABELS = 100;
/** Messages and labels one `labels.apply` call may carry. */
export const MAX_LABEL_APPLY_MESSAGES = 500;
export const MAX_LABEL_APPLY_LABELS = 20;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL = /[\x00-\x1f\x7f]/;

/** 1 to 50 characters once trimmed, no control character. */
export const MailLabelName = z
  .string()
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(MAX_MAIL_LABEL_NAME)
      .refine((s) => !CONTROL.test(s), 'control character'),
  );

/** `#rrggbb`, stored lowercase. */
export const MailLabelColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((s) => s.toLowerCase());

const Id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const MailLabel = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  /** The IMAP keyword that carries the label on the server (`$plimail_...`). */
  keyword: z.string(),
  created_at: z.string(),
});

export const MailLabelList = z.object({ labels: z.array(MailLabel) });

export const MailLabelCreateBody = z.object({ name: MailLabelName, color: MailLabelColor.optional() });

export const MailLabelUpdateBody = z
  .object({ name: MailLabelName.optional(), color: MailLabelColor.optional() })
  .refine((b) => b.name !== undefined || b.color !== undefined, 'nothing to change');

export const MailLabelApplyBody = z
  .object({
    ids: z.array(Id).min(1).max(MAX_LABEL_APPLY_MESSAGES),
    add: z.array(Id).max(MAX_LABEL_APPLY_LABELS).optional(),
    remove: z.array(Id).max(MAX_LABEL_APPLY_LABELS).optional(),
  })
  .refine((b) => (b.add?.length ?? 0) + (b.remove?.length ?? 0) > 0, 'nothing to apply');

/**
 * Why a message was not labelled: `not_found` (not the user's, or deleted), `unsupported` (its folder cannot
 * keep IMAP keywords: no `\*` in PERMANENTFLAGS), `imap` (the server did not confirm), `changed` (the message
 * at that UID is no longer the one the user saw).
 */
export const MailLabelFailReason = z.enum(['not_found', 'unsupported', 'imap', 'changed']);

export const MailLabelApplyResult = z.object({
  ok: z.literal(true),
  /** Messages whose labels changed on the server. */
  updated: z.array(z.string()),
  /** A message can be in both lists when the addition went through and the removal did not. */
  failed: z.array(z.object({ id: z.string(), reason: MailLabelFailReason })),
});

const IdParams = z.object({ id: z.string() });

export const labelsRoutes = defineRoutes([
  {
    id: 'labels.list',
    method: 'GET',
    path: '/api/labels',
    auth: 'session',
    responses: { 200: MailLabelList, 401: ErrorBody },
    spec: `${SPEC}#labelslist`,
  },
  {
    id: 'labels.create',
    method: 'POST',
    path: '/api/labels',
    auth: 'session',
    body: MailLabelCreateBody,
    responses: { 201: z.object({ label: MailLabel }), 400: ErrorBody, 401: ErrorBody, 409: ErrorBody },
    spec: `${SPEC}#labelscreate`,
  },
  {
    id: 'labels.update',
    method: 'PATCH',
    path: '/api/labels/:id',
    auth: 'session',
    params: IdParams,
    body: MailLabelUpdateBody,
    responses: {
      200: z.object({ label: MailLabel }),
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
    },
    spec: `${SPEC}#labelsupdate`,
  },
  {
    id: 'labels.delete',
    method: 'DELETE',
    path: '/api/labels/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#labelsdelete`,
  },
  {
    id: 'labels.apply',
    method: 'POST',
    path: '/api/labels/apply',
    auth: 'session',
    body: MailLabelApplyBody,
    responses: { 200: MailLabelApplyResult, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#labelsapply`,
  },
]);
