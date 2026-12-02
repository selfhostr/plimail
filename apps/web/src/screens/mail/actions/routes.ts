// Routes the second round of mail actions needs and the contract does not have yet. Asked on #49
// (`[noe] DEMANDE`), with these exact shapes; the MSW fixtures answer them meanwhile. Against a server that
// does not have them yet they answer 404, which the actions turn into a visible failure and a rollback.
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
    id: 'mail.pinMessage',
    method: 'PATCH',
    path: '/api/mail/messages/:id/pin',
    auth: 'session',
    params: z.object({ id: Id }),
    body: z.object({ pinned: z.boolean() }),
    responses: {
      200: z.object({ ok: z.literal(true), pinned: z.boolean() }),
      401: ErrorBody,
      404: ErrorBody,
    },
    spec: 'specs/api/mail-actions.md#mailpinmessage',
  },
  {
    id: 'mail.muteThread',
    method: 'PATCH',
    path: '/api/mail/threads/:threadId/mute',
    auth: 'session',
    params: z.object({ threadId: z.string().min(1) }),
    body: z.object({ muted: z.boolean() }),
    responses: { 200: z.object({ ok: z.literal(true), muted: z.boolean() }), 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/mail-actions.md#mailmutethread',
  },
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

export const [pinRoute, muteRoute, attachmentsRoute] = pendingRoutes;
