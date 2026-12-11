// The route the second round of mail actions needs and the contract does not have yet (the attachments view). Asked
// on #49 (`[noe] DEMANDE`), with this exact shape; the MSW fixtures answer it meanwhile.
import { defineRoutes, ErrorBody } from '@plimail/contract';
import { z } from 'zod';

const Id = z.uuid();

export const AttachmentKind = z.enum(['image', 'pdf', 'document', 'sheet', 'archive', 'other']);

export const AttachmentRow = z.object({
  messageId: Id,
  accountId: Id,
  folder: z.string(),
  part: z.string(),
  filename: z.string(),
  type: z.string(),
  size: z.number().int().min(0),
  subject: z.string().nullable(),
  from_name: z.string().nullable(),
  from_email: z.string().nullable(),
  date: z.string().nullable(),
});

export const pendingRoutes = defineRoutes([
  {
    id: 'mail.listAttachments',
    method: 'GET',
    path: '/api/mail/attachments',
    auth: 'session',
    query: z.object({
      accountId: z.string().optional(),
      folder: z.string().optional(),
      kind: AttachmentKind.optional(),
      limit: z.string().optional(),
      offset: z.string().optional(),
    }),
    responses: {
      200: z.object({ attachments: z.array(AttachmentRow), total: z.number().int().min(0) }),
      400: ErrorBody,
      401: ErrorBody,
    },
    spec: 'specs/api/mail-read.md#maillistattachments',
  },
]);

export const [attachmentsRoute] = pendingRoutes;
