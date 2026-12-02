// Sender favicons: specs/api/sender-favicons.md. Not JSON: an image, or an empty body.
import { z } from 'zod';
import { BinaryBody, ErrorBody, NoBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

/** The domain is checked by the route (IDNA, no IP, no port): a bad one is an empty 400, not a JSON error. */
export const SenderFaviconParams = z.object({ domain: z.string() });

export const senderFaviconsRoutes = defineRoutes([
  {
    id: 'senderFavicons.get',
    method: 'GET',
    path: '/api/sender-favicons/:domain',
    auth: 'session',
    params: SenderFaviconParams,
    responses: { 200: BinaryBody, 400: NoBody, 401: ErrorBody, 404: NoBody, 429: NoBody },
    spec: 'specs/api/sender-favicons.md#senderfaviconsget',
  },
]);
