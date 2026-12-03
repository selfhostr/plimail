// `mail.getBody` with the fields the reading pane's safety signs need, asked of the API on issue #49 and not
// in the contract yet. Every new field is optional: until the server sends them, nothing is shown (never a
// guess). Once the contract has them, delete this file and use `route('mail.getBody')` again.
import { route } from '@plimail/client';
import { AttachmentInfo, MessageBody } from '@plimail/contract';
import { z } from 'zod';

export const AuthVerdict = z.enum([
  'pass',
  'fail',
  'softfail',
  'neutral',
  'none',
  'policy',
  'temperror',
  'permerror',
]);
export type AuthVerdict = z.infer<typeof AuthVerdict>;

/** From the topmost `Authentication-Results` stamped by the account's trusted server; null otherwise. */
export const MessageAuthentication = z.object({
  authservId: z.string(),
  spf: AuthVerdict.nullable(),
  dkim: AuthVerdict.nullable(),
  dmarc: AuthVerdict.nullable(),
  arc: AuthVerdict.nullable(),
});
export type MessageAuthentication = z.infer<typeof MessageAuthentication>;

/** `block`: a program or script; `warn`: a document that can carry macros or script. */
export const AttachmentRisk = z.enum(['block', 'warn']);
export type AttachmentRisk = z.infer<typeof AttachmentRisk>;

export const SafeAttachmentInfo = AttachmentInfo.extend({ risk: AttachmentRisk.nullable().optional() });

export const SafeMessageBody = MessageBody.extend({
  attachments: z.array(SafeAttachmentInfo),
  authentication: MessageAuthentication.nullable().optional(),
  firstContact: z.boolean().nullable().optional(),
  smime: z.enum(['encrypted', 'signed']).nullable().optional(),
});
export type SafeMessageBody = z.infer<typeof SafeMessageBody>;

const base = route('mail.getBody');

/** The contract's `mail.getBody`, same id, path and answers, with the 200 above. */
export const getBodyRoute = { ...base, responses: { ...base.responses, 200: SafeMessageBody } };
