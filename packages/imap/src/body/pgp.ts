import { detectInlinePgp, PGP_ENCRYPTED_SNIPPET, pgpBodyKind, type StoredBody } from '@plimail/mime';

export type BodyPgp = 'encrypted' | 'signed' | null;

/**
 * The `pgp` of a body read back from its row. Nothing but the snippet is stored for it: an encrypted
 * message is recognised by its snippet marker, a signed one by its text and attachments, which is how
 * a fresh download decides it too (pgpBodyKind). So the first open and every later one agree.
 */
export function pgpOfStored(body: Pick<StoredBody, 'html' | 'text' | 'attachments' | 'snippet'>): BodyPgp {
  if (body.snippet === PGP_ENCRYPTED_SNIPPET) return 'encrypted';
  return pgpBodyKind({
    pgp: detectInlinePgp(body.text),
    html: body.html,
    attachments: body.attachments.map((a) => ({ contentType: String(a.type ?? '') })),
  });
}
