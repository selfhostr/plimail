// Attachments uploaded once (`mailSend.uploadAttachment`, `mailSend.deleteAttachment`), then named by id in
// `uploadedAttachments` of a send, a scheduled send or a draft (routes/mail-send.ts). Storage in send/uploads.ts.
import { mailSendRoutes } from '@plimail/contract';
import { UUID_RE } from '@plimail/smtp';
import type { Api } from '../route.ts';
import {
  deleteUpload,
  MAX_UPLOAD_BYTES,
  storeUpload,
  UPLOADS_PER_MINUTE,
  uploadName,
  uploadType,
} from '../send/uploads.ts';

const byId = Object.fromEntries(mailSendRoutes.map((r) => [r.id, r])) as {
  [R in (typeof mailSendRoutes)[number] as R['id']]: R;
};

export function registerMailAttachmentRoutes(api: Api): void {
  const { deps } = api;

  api.route(
    byId['mailSend.uploadAttachment'],
    async (c) => {
      const userId = c.get('userId');
      const rate = deps.mailAccounts.rateLimiter.consume(`attach:${userId}`, UPLOADS_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
        return c.json({ error: 'Too many uploads. Try again in a minute.', code: 'rate_limited' }, 429);
      }
      const filename = uploadName(c.req.header('x-filename'));
      if (!filename) return c.json({ error: 'Invalid attachment filename' }, 400);
      const data = Buffer.from(await c.req.arrayBuffer());
      if (!data.length) return c.json({ error: 'The attachment is empty' }, 415);
      if (data.length > MAX_UPLOAD_BYTES) {
        return c.json({ error: 'Attachment too large', maxBytes: MAX_UPLOAD_BYTES }, 413);
      }
      const stored = await storeUpload(
        deps.db,
        userId,
        { filename, contentType: uploadType(c.req.header('content-type')), data },
        new Date(),
      );
      if (stored === 'full') {
        return c.json(
          {
            error: 'Too many files waiting to be sent',
            code: 'attachment_storage_full',
            maxBytes: MAX_UPLOAD_BYTES,
          },
          413,
        );
      }
      return c.json(stored, 201);
    },
    { rawBody: true },
  );

  api.route(byId['mailSend.deleteAttachment'], async (c, { params }) => {
    const gone = UUID_RE.test(params.id) && (await deleteUpload(deps.db, c.get('userId'), params.id));
    return gone ? c.json({ ok: true as const }, 200) : c.json({ error: 'Attachment not found' }, 404);
  });
}
