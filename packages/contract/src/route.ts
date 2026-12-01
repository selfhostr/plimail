import { z } from 'zod';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** The error body every route returns on a 4xx or 5xx. */
export const ErrorBody = z.object({ error: z.string() });

export type RouteContract = {
  /** Stable id, `<group>.<name>`, e.g. `mail.listMessages`. */
  id: string;
  method: HttpMethod;
  /** Express-style path, e.g. `/api/mail/messages/:id`. */
  path: string;
  auth: 'none' | 'session';
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  /** One schema per documented status code. */
  responses: Partial<Record<number, z.ZodType>>;
  /** Where the behaviour is described, e.g. `specs/api/mail-read.md#maillistmessages`. */
  spec: string;
};

export function defineRoutes<const T extends readonly RouteContract[]>(routes: T): T {
  return routes;
}
