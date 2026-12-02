// Routes that Réglages > Données needs and the contract does not have yet (asked on issue #49). Proposed
// shapes, same `ErrorBody` / `OkBody` and session auth as the rest. The UI says « Pas encore disponible »
// when the server answers 404. The downloads (`GET …/export`) are plain files, not JSON: see download.ts.
import { defineRoutes, ErrorBody, OkBody } from '@plimail/contract';
import { z } from 'zod';

const Id = z.object({ id: z.string() });

export const ImportResult = z.object({
  imported: z.number().int(),
  skipped: z.number().int(),
  failed: z.array(z.object({ uid: z.string().nullable(), error: z.string() })),
});

export const MessageOutcome = z.object({
  index: z.number().int(),
  status: z.enum(['imported', 'skipped', 'failed']),
  error: z.string().optional(),
});

export const ExportJob = z.object({
  id: z.string(),
  status: z.enum(['queued', 'running', 'ready', 'failed']),
  progress: z.number().int().min(0).max(100),
  size: z.number().int().nullable(),
  error: z.string().nullable(),
});

export const Deletion = z.object({ scheduledFor: z.string().nullable() });

export const dataRoutes = defineRoutes([
  {
    // Which of these Message-IDs the folder already holds.
    id: 'mailTransfer.check',
    method: 'POST',
    path: '/api/mail-transfer/check',
    auth: 'session',
    body: z.object({ accountId: z.string(), folder: z.string(), messageIds: z.array(z.string()).max(500) }),
    responses: {
      200: z.object({ known: z.array(z.string()) }),
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
    },
    spec: 'specs/api/mail-transfer.md#mailtransfercheck',
  },
  {
    // `raw` is the RFC 822 message in base64. Idempotent: a message already in the folder (same Message-ID,
    // or same content hash when it has none) comes back `skipped`, so a retry never duplicates.
    id: 'mailTransfer.importBatch',
    method: 'POST',
    path: '/api/mail-transfer/import',
    auth: 'session',
    body: z.object({
      accountId: z.string(),
      folder: z.string(),
      messages: z
        .array(z.object({ raw: z.string() }))
        .min(1)
        .max(50),
    }),
    responses: {
      200: z.object({ results: z.array(MessageOutcome) }),
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
    },
    spec: 'specs/api/mail-transfer.md#mailtransferimport',
  },
  {
    id: 'calendar.importIcs',
    method: 'POST',
    path: '/api/calendar/calendars/:id/import',
    auth: 'session',
    params: Id,
    body: z.object({ ics: z.string() }),
    responses: { 200: ImportResult, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/calendar.md#calendarimportics',
  },
  {
    id: 'addressBooks.importVcf',
    method: 'POST',
    path: '/api/address-books/:id/import',
    auth: 'session',
    params: Id,
    body: z.object({ vcf: z.string() }),
    responses: { 200: ImportResult, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/address-books.md#addressbooksimport',
  },
  {
    id: 'exports.start',
    method: 'POST',
    path: '/api/exports',
    auth: 'session',
    body: z.object({ scopes: z.array(z.enum(['mail', 'calendar', 'contacts', 'tasks', 'settings'])).min(1) }),
    responses: { 200: ExportJob, 401: ErrorBody, 409: ErrorBody, 429: ErrorBody },
    spec: 'specs/api/exports.md#exportsstart',
  },
  {
    id: 'exports.get',
    method: 'GET',
    path: '/api/exports/:id',
    auth: 'session',
    params: Id,
    responses: { 200: ExportJob, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/exports.md#exportsget',
  },
  {
    id: 'auth.deletionStatus',
    method: 'GET',
    path: '/api/auth/account/deletion',
    auth: 'session',
    responses: { 200: Deletion, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/auth.md#authdeletionstatus',
  },
  {
    id: 'auth.scheduleDeletion',
    method: 'POST',
    path: '/api/auth/account/deletion',
    auth: 'session',
    body: z.object({ password: z.string(), confirmation: z.literal('supprimer') }),
    responses: {
      200: Deletion,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: 'specs/api/auth.md#authscheduledeletion',
  },
  {
    id: 'auth.cancelDeletion',
    method: 'DELETE',
    path: '/api/auth/account/deletion',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/auth.md#authcanceldeletion',
  },
]);

type Id_ = (typeof dataRoutes)[number]['id'];

export function dRoute<I extends Id_>(id: I): Extract<(typeof dataRoutes)[number], { id: I }> {
  const r = dataRoutes.find((x) => x.id === id);
  if (!r) throw new Error(`unknown route id: ${id}`);
  return r as Extract<(typeof dataRoutes)[number], { id: I }>;
}

/** Plain-file downloads (answered with the file, not JSON). */
export const downloadPaths = {
  mbox: '/api/mail-transfer/export',
  ics: (calendarId: string) => `/api/calendar/calendars/${encodeURIComponent(calendarId)}/export`,
  vcf: (bookId: string) => `/api/address-books/${encodeURIComponent(bookId)}/export`,
  tasks: (listId: string) => `/api/tasks/lists/${encodeURIComponent(listId)}/export`,
  archive: (jobId: string) => `/api/exports/${encodeURIComponent(jobId)}/download`,
};
