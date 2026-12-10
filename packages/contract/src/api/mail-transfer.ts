// Importing an .mbox file into an IMAP folder, from the web (Réglages > Données > Importer). The browser
// reads the file and sends the messages in batches; the server appends each one to the folder unless the
// folder already holds it. Behaviour: specs/api/mail-transfer.md.
import { z } from 'zod';
import { BinaryBody, ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/mail-transfer.md';

/** Message-IDs one `mailTransfer.check` call may ask about. */
export const MAIL_TRANSFER_CHECK_MAX = 500;
/** Messages in one `mailTransfer.import` batch. */
export const MAIL_TRANSFER_BATCH_MAX = 50;

export const MailTransferCheckBody = z.object({
  accountId: z.uuid(),
  /** The folder path, as `mail.listFolders` gives it. */
  folder: z.string().min(1).max(500),
  /** Message-IDs with or without angle brackets. */
  messageIds: z.array(z.string().max(998)).max(MAIL_TRANSFER_CHECK_MAX),
});

/** The Message-IDs of the request the folder holds, spelled as they were sent. */
export const MailTransferCheckResult = z.object({ known: z.array(z.string()) });

export const MailTransferImportBody = z.object({
  accountId: z.uuid(),
  folder: z.string().min(1).max(500),
  messages: z
    .array(
      z.object({
        /** The RFC 822 message, base64. Its Status / X-Status headers give its flags. */
        raw: z.string(),
      }),
    )
    .min(1)
    .max(MAIL_TRANSFER_BATCH_MAX),
});

/** Why one message was not imported. */
export const MailTransferFailure = z.enum([
  /** Not base64, or not a mail message (no header block). */
  'invalid',
  /** Over the 25 MB a message may weigh. */
  'too_large',
  /** The folder could not be searched for the message: it was not added, to never add it twice. */
  'check_failed',
  /** The mail server refused or did not confirm the APPEND. */
  'append_failed',
  /** Left alone after errors in a row in the same batch. */
  'not_tried',
]);
export type MailTransferFailure = z.infer<typeof MailTransferFailure>;

/** One message of the batch, by its position in `messages`. */
export const MailTransferOutcome = z.object({
  index: z.number().int(),
  status: z.enum(['imported', 'skipped', 'failed']),
  /** Only when `failed`: in words, for the person. */
  error: z.string().optional(),
  /** Only when `failed`. */
  code: MailTransferFailure.optional(),
});

export const MailTransferImportResult = z.object({ results: z.array(MailTransferOutcome) });

/** `mailTransfer.export`: one folder of one of the user's accounts, as an .mbox file. */
export const MailTransferExportQuery = z.object({
  accountId: z.uuid(),
  folder: z.string().min(1).max(500),
  /** Only `mbox`; absent means `mbox`. */
  format: z.enum(['mbox']).optional(),
});

export const mailTransferRoutes = defineRoutes([
  {
    id: 'mailTransfer.export',
    method: 'GET',
    path: '/api/mail-transfer/export',
    auth: 'session',
    query: MailTransferExportQuery,
    responses: {
      200: BinaryBody,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailtransferexport`,
  },
  {
    id: 'mailTransfer.check',
    method: 'POST',
    path: '/api/mail-transfer/check',
    auth: 'session',
    body: MailTransferCheckBody,
    responses: {
      200: MailTransferCheckResult,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#mailtransfercheck`,
  },
  {
    id: 'mailTransfer.import',
    method: 'POST',
    path: '/api/mail-transfer/import',
    auth: 'session',
    body: MailTransferImportBody,
    responses: {
      200: MailTransferImportResult,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#mailtransferimport`,
  },
]);
