import { z } from 'zod';
import { BinaryBody, ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/exports.md';

/**
 * What an archive can hold. There is no `mail` scope on purpose: messages stay on the IMAP server, and a
 * request for it is refused with 400 like any unknown scope. Tasks live on the user's CalDAV server too.
 */
export const ExportScope = z.enum(['settings', 'contacts', 'calendar', 'rules']);

export const ExportJob = z.object({
  id: z.string(),
  status: z.enum(['queued', 'running', 'ready', 'failed']),
  progress: z.number().int().min(0).max(100),
  /** Bytes of the finished archive, null until `ready`. */
  size: z.number().int().nullable(),
  error: z.string().nullable(),
});

export const StartExportBody = z.object({ scopes: z.array(ExportScope).min(1) });

export const ExportIdParams = z.object({ id: z.string() });

export const exportsRoutes = defineRoutes([
  {
    id: 'exports.start',
    method: 'POST',
    path: '/api/exports',
    auth: 'session',
    body: StartExportBody,
    responses: { 200: ExportJob, 400: ErrorBody, 401: ErrorBody, 409: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#exportsstart`,
  },
  {
    id: 'exports.get',
    method: 'GET',
    path: '/api/exports/:id',
    auth: 'session',
    params: ExportIdParams,
    responses: { 200: ExportJob, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#exportsget`,
  },
  {
    /** The finished archive (`.tar.gz`) as an attachment: raw bytes. */
    id: 'exports.download',
    method: 'GET',
    path: '/api/exports/:id/download',
    auth: 'session',
    params: ExportIdParams,
    responses: { 200: z.union([z.string(), BinaryBody]), 401: ErrorBody, 404: ErrorBody, 409: ErrorBody },
    spec: `${SPEC}#exportsdownload`,
  },
]);
