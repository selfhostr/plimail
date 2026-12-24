// "Analysé par Plimail": the server's scan of a message's attachments (mail.getAttachmentScan), and how its
// verdict joins the name-based risk of attachments.ts. A `danger` verdict asks before the download as a
// program does; a `warn` one only shows its badge. No answer yet, or none at all, changes nothing: the badge
// stays away and the name-based checks still apply.
import { route } from '@plimail/client';
import type { AttachmentScan } from '@plimail/contract';
import { useQuery } from '@tanstack/react-query';
import { api, retryReads } from '../../../app/api.ts';
import type { AttachmentRisk } from './routes.ts';

export type { AttachmentScan };

export const attachmentScanKey = (messageId: string) => ['mail.getAttachmentScan', messageId] as const;

/** The scan of every attachment of `messageId`; ask it only when the message has attachments. */
export function useAttachmentScan(messageId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: attachmentScanKey(messageId ?? ''),
    queryFn: ({ signal }) =>
      api.call(route('mail.getAttachmentScan'), { params: { id: messageId ?? '' } }, { signal }),
    enabled: !!messageId && enabled,
    // A message's attachments never change; a part not read this time is read again on the next opening.
    staleTime: 10 * 60_000,
    gcTime: 2 * 60_000,
    retry: retryReads(undefined, 1),
  });
}

/** The scans of a message by part, for the chips to look theirs up. */
export function scansByPart(scans: readonly AttachmentScan[] | undefined): Map<string, AttachmentScan> {
  return new Map((scans ?? []).map((s) => [s.part, s]));
}

/** The level a verdict stands for: `danger` is `block`, `warn` is `warn`, `ok` none. */
export function scanLevel(scan: Pick<AttachmentScan, 'verdict'> | null | undefined): AttachmentRisk | null {
  if (scan?.verdict === 'danger') return 'block';
  if (scan?.verdict === 'warn') return 'warn';
  return null;
}
